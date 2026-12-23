//! The wire layout of the voxel stream (docs/data-formats.md, "Voxel stream").

use std::io::Read;

/// Bytes of one DELTA block: `int32 x, y, z` and `uint32 mask`.
pub const WIRE_BLOCK_BYTES: usize = 16;
/// Bytes of one FULL group: a 16 byte key and 4096 `uint64` page words.
pub const WIRE_GROUP_BYTES: usize = 32_784;
/// Larger decoded payloads are rejected, as r3v_ros does.
pub const MAX_PAYLOAD_BYTES: usize = 1 << 30;
/// Most blocks a map holds (about 1 GiB of memory). A payload limit alone does not bound it: a
/// full 1 GiB FULL is 268 million blocks.
pub const MAX_STORE_BLOCKS: usize = 1 << 25;

/// Origin of a 4x4x2 block in voxels of the r3v Y-up world (x and y multiples of 4, z of 2).
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct BlockKey {
    pub x: i32,
    pub y: i32,
    pub z: i32,
}

/// What a message does to the map.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum UpdateKind {
    /// Changes blocks.
    Delta,
    /// Replaces the whole map.
    Full,
}

/// One `VoxelMapUpdate` message as recorded.
#[derive(Clone, PartialEq, Debug)]
pub struct VoxelUpdate {
    /// Receive time of the record.
    pub t_ns: i64,
    pub session: u64,
    pub sequence: u64,
    pub kind: UpdateKind,
    /// 0 none, 1 zstd.
    pub compression: u8,
    /// Voxel edge in meters.
    pub resolution: f64,
    /// The payload, still compressed when `compression == 1`.
    pub data: Vec<u8>,
}

/// Why voxel data could not be used.
#[derive(Clone, PartialEq, Eq, Debug, thiserror::Error)]
pub enum VoxelError {
    /// A block or group origin that is not on its grid (or a group key out of range).
    #[error("unaligned voxel block origin ({x}, {y}, {z})")]
    Unaligned { x: i32, y: i32, z: i32 },
    #[error("payload of {len} bytes is not a multiple of {unit}")]
    BadLength { len: usize, unit: usize },
    /// A level of detail the map does not have.
    #[error("no level of detail {0}")]
    BadLevel(u8),
    #[error("unknown compression {0}")]
    UnknownCompression(u8),
    /// Above [`MAX_PAYLOAD_BYTES`] (the number is bytes) or [`MAX_STORE_BLOCKS`] (blocks).
    #[error("voxel data too big: {0}")]
    TooBig(u64),
    #[error("cannot decompress payload: {0}")]
    Decompress(String),
    #[error("cannot read voxel table: {0}")]
    Table(String),
    #[error("cannot access the voxel cache: {0}")]
    Cache(String),
}

/// The payload of `update`, decompressed. Payloads above [`MAX_PAYLOAD_BYTES`] are rejected
/// before anything is allocated for them.
pub fn decode_payload(update: &VoxelUpdate) -> Result<Vec<u8>, VoxelError> {
    let data = &update.data;
    let limited = |len: u64| {
        if len > MAX_PAYLOAD_BYTES as u64 {
            Err(VoxelError::TooBig(len))
        } else {
            Ok(())
        }
    };
    match update.compression {
        0 => {
            limited(data.len() as u64)?;
            Ok(data.clone())
        }
        1 => {
            let decompress = |e: std::io::Error| VoxelError::Decompress(e.to_string());
            match zstd::zstd_safe::get_frame_content_size(data) {
                Ok(Some(size)) => {
                    limited(size)?;
                    zstd::bulk::decompress(data, size as usize).map_err(decompress)
                }
                // The voxelizer sets the size; a frame without it is read up to the limit.
                Ok(None) => {
                    let mut out = Vec::new();
                    zstd::stream::read::Decoder::new(data.as_slice())
                        .map_err(decompress)?
                        .take(MAX_PAYLOAD_BYTES as u64 + 1)
                        .read_to_end(&mut out)
                        .map_err(decompress)?;
                    limited(out.len() as u64)?;
                    Ok(out)
                }
                Err(_) => Err(VoxelError::Decompress("not a zstd frame".to_owned())),
            }
        }
        other => Err(VoxelError::UnknownCompression(other)),
    }
}
