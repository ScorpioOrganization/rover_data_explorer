//! Voxel histories for tests: build [`VoxelUpdate`] sequences and write them in the cache layout
//! of the ingest (M1.12). The encoders here are independent of the store under test.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use arrow::array::{ArrayRef, Float64Array, Int64Array, UInt64Array};
use arrow::record_batch::RecordBatch;
use parquet::arrow::ArrowWriter;

use crate::wire::{BlockKey, UpdateKind, VoxelUpdate};

/// `(x, y, z, mask)` of a 4x4x2 block, x and y multiples of 4, z of 2.
pub type Block = (i32, i32, i32, u32);

/// The DELTA payload of `blocks`.
pub fn delta_payload(blocks: &[Block]) -> Vec<u8> {
    let mut out = Vec::with_capacity(blocks.len() * 16);
    for &(x, y, z, mask) in blocks {
        for v in [x, y, z] {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out.extend_from_slice(&mask.to_le_bytes());
    }
    out
}

/// The FULL payload holding exactly `blocks`, groups in ascending key order.
pub fn full_payload(blocks: &[Block]) -> Vec<u8> {
    let mut groups = std::collections::BTreeMap::<(i32, i32, i32), Vec<u64>>::new();
    for &(x, y, z, mask) in blocks {
        let words = groups
            .entry((x.div_euclid(64), y.div_euclid(64), z.div_euclid(64)))
            .or_insert_with(|| vec![0; 4096]);
        let (bx, by, bz) = (
            x.rem_euclid(64) as usize / 4,
            y.rem_euclid(64) as usize / 4,
            z.rem_euclid(64) as usize / 4,
        );
        let mut page = 0;
        for i in 0..4 {
            page |= ((bx >> i) & 1) << (3 * i);
            page |= ((by >> i) & 1) << (3 * i + 1);
            page |= ((bz >> i) & 1) << (3 * i + 2);
        }
        words[page] |= u64::from(mask) << (if z.rem_euclid(4) == 2 { 32 } else { 0 });
    }
    let mut out = Vec::new();
    for ((x, y, z), words) in groups {
        for v in [x, y, z, 0] {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for word in words {
            out.extend_from_slice(&word.to_le_bytes());
        }
    }
    out
}

/// A `BlockKey` and mask list as [`Block`]s.
pub fn blocks_of(blocks: impl IntoIterator<Item = (BlockKey, u32)>) -> Vec<Block> {
    let mut out: Vec<Block> = blocks
        .into_iter()
        .map(|(k, mask)| (k.x, k.y, k.z, mask))
        .collect();
    out.sort_unstable();
    out
}

/// Builds a voxel history message by message. Session 1, resolution 0.02 and no compression
/// until set otherwise; each setting holds for the messages added after it.
pub struct HistoryBuilder {
    session: u64,
    resolution: f64,
    zstd: bool,
    updates: Vec<VoxelUpdate>,
}

impl Default for HistoryBuilder {
    fn default() -> Self {
        Self::new()
    }
}

impl HistoryBuilder {
    pub fn new() -> Self {
        Self {
            session: 1,
            resolution: 0.02,
            zstd: false,
            updates: Vec::new(),
        }
    }

    pub fn session(&mut self, id: u64) -> &mut Self {
        self.session = id;
        self
    }

    pub fn resolution(&mut self, m: f64) -> &mut Self {
        self.resolution = m;
        self
    }

    /// Compress the payloads of the following messages with zstd.
    pub fn zstd(&mut self, on: bool) -> &mut Self {
        self.zstd = on;
        self
    }

    pub fn full(&mut self, t_ns: i64, sequence: u64, blocks: &[Block]) -> &mut Self {
        self.message(t_ns, sequence, UpdateKind::Full, full_payload(blocks))
    }

    pub fn delta(&mut self, t_ns: i64, sequence: u64, blocks: &[Block]) -> &mut Self {
        self.message(t_ns, sequence, UpdateKind::Delta, delta_payload(blocks))
    }

    /// An empty DELTA.
    pub fn heartbeat(&mut self, t_ns: i64, sequence: u64) -> &mut Self {
        self.message(t_ns, sequence, UpdateKind::Delta, Vec::new())
    }

    /// A message with the given uncompressed payload (compressed when [`Self::zstd`] is on).
    pub fn message(
        &mut self,
        t_ns: i64,
        sequence: u64,
        kind: UpdateKind,
        payload: Vec<u8>,
    ) -> &mut Self {
        let data = if self.zstd {
            zstd::bulk::compress(&payload, 3).expect("zstd")
        } else {
            payload
        };
        self.updates.push(VoxelUpdate {
            t_ns,
            session: self.session,
            sequence,
            kind,
            compression: u8::from(self.zstd),
            resolution: self.resolution,
            data,
        });
        self
    }

    pub fn build(&self) -> Vec<VoxelUpdate> {
        self.updates.clone()
    }

    /// Writes `dir/tables/<entry>.parquet` (two rows per row group) and
    /// `dir/voxels/<entry>/updates.bin`; returns the two paths.
    pub fn write_cache(&self, dir: &Path, entry: &str) -> std::io::Result<(PathBuf, PathBuf)> {
        let table = dir.join("tables").join(format!("{entry}.parquet"));
        let updates = dir.join("voxels").join(entry).join("updates.bin");
        std::fs::create_dir_all(table.parent().expect("parent"))?;
        std::fs::create_dir_all(updates.parent().expect("parent"))?;
        let mut bytes = Vec::new();
        let mut offsets = Vec::new();
        for u in &self.updates {
            offsets.push(bytes.len() as u64);
            bytes.extend_from_slice(&u.data);
        }
        std::fs::write(&updates, bytes)?;

        let int = |f: &dyn Fn(&VoxelUpdate) -> i64| -> ArrayRef {
            Arc::new(Int64Array::from_iter_values(self.updates.iter().map(f)))
        };
        let uint = |f: &dyn Fn(&VoxelUpdate) -> u64| -> ArrayRef {
            Arc::new(UInt64Array::from_iter_values(self.updates.iter().map(f)))
        };
        let batch = RecordBatch::try_from_iter([
            (
                "row",
                Arc::new(UInt64Array::from_iter_values(0..offsets.len() as u64)) as ArrayRef,
            ),
            ("t_ns", int(&|u| u.t_ns)),
            ("stamp_ns", int(&|u| u.t_ns)),
            ("session", uint(&|u| u.session)),
            ("sequence", uint(&|u| u.sequence)),
            ("kind", int(&|u| i64::from(u.kind == UpdateKind::Full))),
            ("compression", int(&|u| i64::from(u.compression))),
            (
                "resolution",
                Arc::new(Float64Array::from_iter_values(
                    self.updates.iter().map(|u| u.resolution),
                )) as ArrayRef,
            ),
            (
                "data_offset",
                Arc::new(UInt64Array::from(offsets.clone())) as ArrayRef,
            ),
            ("data_len", uint(&|u| u.data.len() as u64)),
        ])
        .map_err(std::io::Error::other)?;
        let mut writer = ArrowWriter::try_new(File::create(&table)?, batch.schema(), None)
            .map_err(std::io::Error::other)?;
        for start in (0..batch.num_rows()).step_by(2) {
            let rows = batch.slice(start, 2.min(batch.num_rows() - start));
            writer.write(&rows).map_err(std::io::Error::other)?;
            writer.flush().map_err(std::io::Error::other)?;
        }
        writer.close().map_err(std::io::Error::other)?;
        Ok((table, updates))
    }
}
