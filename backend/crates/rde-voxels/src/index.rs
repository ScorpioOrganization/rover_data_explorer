//! The index of a voxel cache: `index.parquet` and `validity.json` in `voxels/<entry>/`
//! (docs/cache.md, "Voxel cache").

use std::fs::File;
use std::io::Read;
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use arrow::array::{Array, ArrayRef, AsArray, Int64Array, StringArray, UInt8Array};
use arrow::array::{UInt32Array, UInt64Array};
use arrow::datatypes::{Int64Type, UInt8Type, UInt32Type, UInt64Type};
use arrow::record_batch::RecordBatch;
use parquet::arrow::ArrowWriter;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use parquet::basic::{Compression, ZstdLevel};
use parquet::file::properties::WriterProperties;
use serde::{Deserialize, Serialize};

use crate::replay::{Segment, ValidityInterval};
use crate::wire::{MAX_PAYLOAD_BYTES, VoxelError, WIRE_BLOCK_BYTES, WIRE_GROUP_BYTES};

pub(crate) const INDEX_FILE: &str = "index.parquet";
pub(crate) const VALIDITY_FILE: &str = "validity.json";
pub(crate) const KEYFRAMES_DIR: &str = "keyframes";
pub(crate) const DELTAS_FILE: &str = "deltas.bin";
pub(crate) const LOD_DIR: &str = "lod";
/// `i64 t_ns, u32 n` in front of the blocks of a record of `deltas.bin`.
pub(crate) const DELTA_HEADER_BYTES: usize = 12;

const KEYFRAME: &str = "keyframe";
const DELTA: &str = "delta";

pub(crate) fn cache_error(path: &Path, e: impl std::fmt::Display) -> VoxelError {
    VoxelError::Cache(format!("{}: {e}", path.display()))
}

/// The keyframes of `lod` are here (levels above 0 below `lod/<level>/`).
pub(crate) fn level_dir(dir: &Path, lod: u8) -> PathBuf {
    if lod == 0 {
        dir.to_path_buf()
    } else {
        dir.join(LOD_DIR).join(lod.to_string())
    }
}

pub(crate) fn keyframe_path(dir: &Path, lod: u8, t_ns: i64) -> PathBuf {
    level_dir(dir, lod)
        .join(KEYFRAMES_DIR)
        .join(format!("{t_ns}.bin.zst"))
}

/// A keyframe: the whole map after every update up to `t_ns`.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct KeyframeRef {
    pub lod: u8,
    pub t_ns: i64,
    pub sequence: u64,
    pub session: u64,
    /// Bytes of the compressed file.
    pub len: u64,
    pub blocks: u32,
    /// Index into [`VoxelIndex::segments`].
    pub segment: u32,
}

/// A record of `deltas.bin`.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct DeltaRef {
    pub lod: u8,
    pub t_ns: i64,
    pub sequence: u64,
    pub session: u64,
    /// Of the record, header included.
    pub offset: u64,
    pub len: u64,
    pub blocks: u32,
    pub segment: u32,
}

/// One row of `index.parquet`.
pub(crate) enum Row {
    Keyframe(KeyframeRef),
    Delta(DeltaRef),
}

/// The final map of an entry, the one [`crate::VoxelReader::info`] tells about.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct FinalMap {
    pub voxels_per_level: Vec<u64>,
    /// Meters in the r3v world.
    pub min: [f64; 3],
    pub max: [f64; 3],
}

/// `validity.json`.
#[derive(Debug, Default, Serialize, Deserialize)]
pub(crate) struct Validity {
    pub validity: Vec<ValidityInterval>,
    pub segments: Vec<Segment>,
    /// `voxels.lod_levels` the cache was built with.
    pub lod_levels: Vec<f64>,
    /// Times of the FULLs that replaced the map inside a segment.
    pub replaced_ns: Vec<i64>,
    pub final_map: FinalMap,
}

pub(crate) fn write_validity(dir: &Path, file: &Validity) -> Result<(), VoxelError> {
    let path = dir.join(VALIDITY_FILE);
    let bytes = serde_json::to_vec_pretty(file).map_err(|e| cache_error(&path, e))?;
    std::fs::write(&path, bytes).map_err(|e| cache_error(&path, e))
}

pub(crate) fn write_index(dir: &Path, rows: &[Row]) -> Result<(), VoxelError> {
    macro_rules! column {
        ($array:ty, $field:ident) => {
            Arc::new(<$array>::from_iter_values(rows.iter().map(|r| match r {
                Row::Keyframe(k) => k.$field,
                Row::Delta(d) => d.$field,
            }))) as ArrayRef
        };
    }
    let path = dir.join(INDEX_FILE);
    let batch = RecordBatch::try_from_iter([
        ("lod", column!(UInt8Array, lod)),
        ("t_ns", column!(Int64Array, t_ns)),
        ("sequence", column!(UInt64Array, sequence)),
        ("session", column!(UInt64Array, session)),
        (
            "kind",
            Arc::new(StringArray::from_iter_values(rows.iter().map(
                |r| match r {
                    Row::Keyframe(_) => KEYFRAME,
                    Row::Delta(_) => DELTA,
                },
            ))) as ArrayRef,
        ),
        (
            "offset",
            Arc::new(UInt64Array::from_iter_values(rows.iter().map(
                |r| match r {
                    Row::Keyframe(_) => 0,
                    Row::Delta(d) => d.offset,
                },
            ))) as ArrayRef,
        ),
        ("len", column!(UInt64Array, len)),
        ("blocks", column!(UInt32Array, blocks)),
        ("segment", column!(UInt32Array, segment)),
    ])
    .map_err(|e| cache_error(&path, e))?;
    let properties = WriterProperties::builder()
        .set_compression(Compression::ZSTD(ZstdLevel::default()))
        .build();
    let file = File::create(&path).map_err(|e| cache_error(&path, e))?;
    let mut writer = ArrowWriter::try_new(file, batch.schema(), Some(properties))
        .map_err(|e| cache_error(&path, e))?;
    writer.write(&batch).map_err(|e| cache_error(&path, e))?;
    writer.close().map_err(|e| cache_error(&path, e))?;
    Ok(())
}

/// The rows of `index.parquet`, in file order.
fn read_rows(path: &Path) -> Result<Vec<Row>, VoxelError> {
    let file = File::open(path).map_err(|e| cache_error(path, e))?;
    let batches = ParquetRecordBatchReaderBuilder::try_new(file)
        .and_then(|b| b.build())
        .map_err(|e| cache_error(path, e))?;
    let mut rows = Vec::new();
    for batch in batches {
        let batch = batch.map_err(|e| cache_error(path, e))?;
        let column = |name: &str| {
            batch
                .column_by_name(name)
                .filter(|c| c.null_count() == 0)
                .ok_or_else(|| cache_error(path, format!("column {name}")))
        };
        macro_rules! values {
            ($name:literal, $type:ty) => {
                column($name)?
                    .as_primitive_opt::<$type>()
                    .ok_or_else(|| cache_error(path, format!("type of {}", $name)))?
            };
        }
        let lod = values!("lod", UInt8Type);
        let t_ns = values!("t_ns", Int64Type);
        let sequence = values!("sequence", UInt64Type);
        let session = values!("session", UInt64Type);
        let offset = values!("offset", UInt64Type);
        let len = values!("len", UInt64Type);
        let blocks = values!("blocks", UInt32Type);
        let segment = values!("segment", UInt32Type);
        let kind = column("kind")?
            .as_string_opt::<i32>()
            .ok_or_else(|| cache_error(path, "type of kind"))?;
        for i in 0..batch.num_rows() {
            rows.push(match kind.value(i) {
                KEYFRAME => Row::Keyframe(KeyframeRef {
                    lod: lod.value(i),
                    t_ns: t_ns.value(i),
                    sequence: sequence.value(i),
                    session: session.value(i),
                    len: len.value(i),
                    blocks: blocks.value(i),
                    segment: segment.value(i),
                }),
                DELTA => Row::Delta(DeltaRef {
                    lod: lod.value(i),
                    t_ns: t_ns.value(i),
                    sequence: sequence.value(i),
                    session: session.value(i),
                    offset: offset.value(i),
                    len: len.value(i),
                    blocks: blocks.value(i),
                    segment: segment.value(i),
                }),
                other => return Err(cache_error(path, format!("kind {other}"))),
            });
        }
    }
    Ok(rows)
}

/// The keyframes and deltas of one voxel entry.
#[derive(Debug)]
pub struct VoxelIndex {
    dir: PathBuf,
    /// Ascending by `(lod, t_ns)`.
    keyframes: Vec<KeyframeRef>,
    /// Ascending by `(lod, t_ns)`, equal times in replay order.
    deltas: Vec<DeltaRef>,
    validity: Validity,
}

impl VoxelIndex {
    /// Loads `index.parquet` and `validity.json` of `dir` ([`crate::voxel_dir`]).
    pub fn open(dir: &Path) -> Result<Self, VoxelError> {
        let path = dir.join(VALIDITY_FILE);
        let bytes = std::fs::read(&path).map_err(|e| cache_error(&path, e))?;
        let validity = serde_json::from_slice(&bytes).map_err(|e| cache_error(&path, e))?;
        let (mut keyframes, mut deltas) = (Vec::new(), Vec::new());
        for row in read_rows(&dir.join(INDEX_FILE))? {
            match row {
                Row::Keyframe(k) => keyframes.push(k),
                Row::Delta(d) => deltas.push(d),
            }
        }
        keyframes.sort_by_key(|k| (k.lod, k.t_ns));
        deltas.sort_by_key(|d| (d.lod, d.t_ns));
        Ok(Self {
            dir: dir.to_path_buf(),
            keyframes,
            deltas,
            validity,
        })
    }

    /// The valid and invalid stretches, as [`crate::ReplaySummary::validity`].
    pub fn validity(&self) -> &[ValidityInterval] {
        &self.validity.validity
    }

    pub fn segments(&self) -> &[Segment] {
        &self.validity.segments
    }

    /// The latest keyframe of `lod` not after `t_ns` inside the valid stretch that holds `t_ns`;
    /// `None` when the map is not valid then.
    pub fn keyframe_at(&self, lod: u8, t_ns: i64) -> Option<KeyframeRef> {
        let stretch = self
            .validity()
            .iter()
            .find(|v| v.valid && v.t0_ns <= t_ns && t_ns < v.t1_ns)?;
        let end = self
            .keyframes
            .partition_point(|k| (k.lod, k.t_ns) <= (lod, t_ns));
        let keyframe = self.keyframes[..end].last()?;
        (keyframe.lod == lod && keyframe.t_ns >= stretch.t0_ns).then(|| keyframe.clone())
    }

    /// The deltas of `lod` with `t0_ns < t_ns <= t1_ns`.
    pub fn deltas_between(&self, lod: u8, t0_ns: i64, t1_ns: i64) -> Vec<DeltaRef> {
        let after = |t: i64| self.deltas.partition_point(|d| (d.lod, d.t_ns) <= (lod, t));
        let (start, end) = (after(t0_ns), after(t1_ns));
        self.deltas[start..end.max(start)].to_vec()
    }

    pub(crate) fn lod_levels(&self) -> &[f64] {
        &self.validity.lod_levels
    }

    pub(crate) fn replaced_ns(&self) -> &[i64] {
        &self.validity.replaced_ns
    }

    pub(crate) fn final_map(&self) -> &FinalMap {
        &self.validity.final_map
    }

    /// The latest keyframe of `lod` of `segment` not after `t_ns`.
    pub(crate) fn segment_keyframe(&self, lod: u8, segment: u32, t_ns: i64) -> Option<KeyframeRef> {
        let end = self
            .keyframes
            .partition_point(|k| (k.lod, k.t_ns) <= (lod, t_ns));
        self.keyframes[..end]
            .iter()
            .rev()
            .take_while(|k| k.lod == lod)
            .find(|k| k.segment == segment)
            .cloned()
    }

    #[cfg(test)]
    pub(crate) fn all_keyframes(&self) -> &[KeyframeRef] {
        &self.keyframes
    }

    /// The FULL payload of `keyframe`, decompressed.
    pub fn read_keyframe(&self, keyframe: &KeyframeRef) -> Result<Vec<u8>, VoxelError> {
        let path = keyframe_path(&self.dir, keyframe.lod, keyframe.t_ns);
        let file = File::open(&path).map_err(|e| cache_error(&path, e))?;
        let mut payload = Vec::new();
        zstd::stream::read::Decoder::new(file)
            .map_err(|e| cache_error(&path, e))?
            .take(MAX_PAYLOAD_BYTES as u64 + 1)
            .read_to_end(&mut payload)
            .map_err(|e| cache_error(&path, e))?;
        if payload.len() > MAX_PAYLOAD_BYTES {
            return Err(VoxelError::TooBig(payload.len() as u64));
        }
        Ok(payload)
    }

    /// [`VoxelIndex::read_keyframe`] one group at a time: the map of a long recording is large and
    /// a crop box needs little of it.
    pub(crate) fn read_keyframe_groups(
        &self,
        keyframe: &KeyframeRef,
        each: impl FnMut(&[u8; WIRE_GROUP_BYTES]) -> Result<(), VoxelError>,
    ) -> Result<(), VoxelError> {
        let path = keyframe_path(&self.dir, keyframe.lod, keyframe.t_ns);
        let file = File::open(&path).map_err(|e| cache_error(&path, e))?;
        let decoder = zstd::stream::read::Decoder::new(file).map_err(|e| cache_error(&path, e))?;
        for_each_group(decoder, each).map_err(|e| match e {
            VoxelError::Cache(e) => cache_error(&path, e),
            e => e,
        })
    }

    /// The DELTA payload of `delta`: `blocks * 16` bytes.
    pub fn read_delta(&self, delta: &DeltaRef) -> Result<Vec<u8>, VoxelError> {
        let path = level_dir(&self.dir, delta.lod).join(DELTAS_FILE);
        let len = u64::from(delta.blocks) * WIRE_BLOCK_BYTES as u64;
        if delta.len != DELTA_HEADER_BYTES as u64 + len || len > MAX_PAYLOAD_BYTES as u64 {
            return Err(cache_error(&path, "bad record length"));
        }
        let file = File::open(&path).map_err(|e| cache_error(&path, e))?;
        let mut payload = vec![0; len as usize];
        file.read_exact_at(&mut payload, delta.offset + DELTA_HEADER_BYTES as u64)
            .map_err(|e| cache_error(&path, e))?;
        Ok(payload)
    }
}

/// Gives every FULL group of `payload` to `each`; at most [`MAX_PAYLOAD_BYTES`].
fn for_each_group(
    mut payload: impl Read,
    mut each: impl FnMut(&[u8; WIRE_GROUP_BYTES]) -> Result<(), VoxelError>,
) -> Result<(), VoxelError> {
    let mut group = Box::new([0; WIRE_GROUP_BYTES]);
    let mut total = 0;
    loop {
        let mut len = 0;
        while len < WIRE_GROUP_BYTES {
            match payload.read(&mut group[len..]) {
                Ok(0) => break,
                Ok(n) => len += n,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                Err(e) => return Err(VoxelError::Cache(e.to_string())),
            }
        }
        if len == 0 {
            return Ok(());
        }
        total += len;
        if total > MAX_PAYLOAD_BYTES {
            return Err(VoxelError::TooBig(total as u64));
        }
        if len < WIRE_GROUP_BYTES {
            return Err(VoxelError::BadLength {
                len: total,
                unit: WIRE_GROUP_BYTES,
            });
        }
        each(&group)?;
    }
}

#[cfg(test)]
mod group_tests {
    use super::*;

    #[test]
    fn groups_are_given_one_by_one_and_a_cut_one_is_an_error() {
        let bytes: Vec<u8> = (0..2 * WIRE_GROUP_BYTES).map(|i| (i % 251) as u8).collect();
        let mut got = Vec::new();
        for_each_group(bytes.as_slice(), |group| {
            got.extend_from_slice(group);
            Ok(())
        })
        .unwrap();
        assert_eq!(got, bytes);
        let cut = for_each_group(&bytes[..WIRE_GROUP_BYTES + 5], |_| Ok(()));
        assert!(matches!(cut, Err(VoxelError::BadLength { .. })), "{cut:?}");
    }
}
