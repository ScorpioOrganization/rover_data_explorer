//! Reading the voxel table of the ingest (M1.12): the main table `tables/<entry>.parquet` and the
//! payload bytes in `voxels/<entry>/updates.bin`.

use std::fs::File;
use std::os::unix::fs::FileExt;
use std::path::Path;

use arrow::array::{Array, ArrayRef, AsArray};
use arrow::compute::cast;
use arrow::datatypes::{DataType, Float64Type, Int64Type, UInt64Type};
use arrow::record_batch::RecordBatch;
use parquet::arrow::ProjectionMask;
use parquet::arrow::arrow_reader::{ParquetRecordBatchReader, ParquetRecordBatchReaderBuilder};

use crate::wire::{MAX_PAYLOAD_BYTES, UpdateKind, VoxelError, VoxelUpdate};

const COLUMNS: [(&str, DataType); 8] = [
    ("t_ns", DataType::Int64),
    ("session", DataType::UInt64),
    ("sequence", DataType::UInt64),
    ("kind", DataType::Int64),
    ("compression", DataType::Int64),
    ("resolution", DataType::Float64),
    ("data_offset", DataType::UInt64),
    ("data_len", DataType::UInt64),
];

fn table_error(e: impl std::fmt::Display) -> VoxelError {
    VoxelError::Table(e.to_string())
}

/// The columns of `batch` in the order and types of [`COLUMNS`].
fn columns(batch: &RecordBatch) -> Result<Vec<ArrayRef>, VoxelError> {
    COLUMNS
        .iter()
        .map(|(name, data_type)| {
            let column = batch
                .column_by_name(name)
                .ok_or_else(|| VoxelError::Table(format!("column {name} missing")))?;
            cast(column, data_type).map_err(table_error)
        })
        .collect()
}

struct Updates {
    batches: ParquetRecordBatchReader,
    /// The batch being read and the next row in it.
    current: Vec<ArrayRef>,
    next: usize,
    /// Rows before the current batch, for messages.
    before: usize,
    payloads: File,
    payload_bytes: u64,
    failed: bool,
}

impl Updates {
    fn row(&self, i: usize) -> Result<VoxelUpdate, VoxelError> {
        let row = self.before + i;
        let c = &self.current;
        if let Some(at) = c.iter().position(|a| a.is_null(i)) {
            return Err(VoxelError::Table(format!(
                "row {row}: {} is null",
                COLUMNS[at].0
            )));
        }
        let int = |at: usize| c[at].as_primitive::<Int64Type>().value(i);
        let uint = |at: usize| c[at].as_primitive::<UInt64Type>().value(i);
        let kind = match int(3) {
            0 => UpdateKind::Delta,
            1 => UpdateKind::Full,
            other => return Err(VoxelError::Table(format!("row {row}: kind {other}"))),
        };
        let compression = u8::try_from(int(4))
            .map_err(|_| VoxelError::Table(format!("row {row}: compression {}", int(4))))?;
        let (offset, len) = (uint(6), uint(7));
        // Checked before the buffer is made, so a corrupt length allocates nothing.
        let end = offset.checked_add(len);
        if len > MAX_PAYLOAD_BYTES as u64 || end.is_none_or(|end| end > self.payload_bytes) {
            return Err(VoxelError::Table(format!(
                "row {row}: {len} bytes at {offset} are not in updates.bin ({} bytes)",
                self.payload_bytes
            )));
        }
        let mut data = vec![0; len as usize];
        self.payloads
            .read_exact_at(&mut data, offset)
            .map_err(|e| VoxelError::Table(format!("row {row}: {e}")))?;
        Ok(VoxelUpdate {
            t_ns: int(0),
            session: uint(1),
            sequence: uint(2),
            kind,
            compression,
            resolution: c[5].as_primitive::<Float64Type>().value(i),
            data,
        })
    }
}

impl Iterator for Updates {
    type Item = Result<VoxelUpdate, VoxelError>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if self.failed {
                return None;
            }
            let rows = self.current.first().map_or(0, |c| c.len());
            if self.next < rows {
                self.next += 1;
                return Some(self.row(self.next - 1));
            }
            let batch = self.batches.next()?;
            match batch.map_err(table_error).and_then(|b| columns(&b)) {
                Ok(columns) => {
                    self.before += rows;
                    self.current = columns;
                    self.next = 0;
                }
                Err(e) => {
                    self.failed = true;
                    return Some(Err(e));
                }
            }
        }
    }
}

/// Streams the updates of a voxel entry in file order. The paths are
/// `SessionCache::table_path(<entry>)` and `SessionCache::voxel_updates_path(<entry>)`.
///
/// A row that cannot be read is an `Err` and the rows after it still come; a batch that cannot
/// be read is one `Err` and ends the iteration. Leaving an `Err` out of the replay is not safe:
/// a skipped row shows as a sequence gap only when another message follows, and after a batch
/// error none does. Call `Replay::skip_bad_update` for every `Err`.
pub fn read_updates(
    table: &Path,
    updates_bin: &Path,
) -> Result<impl Iterator<Item = Result<VoxelUpdate, VoxelError>>, VoxelError> {
    let open = |path: &Path| {
        File::open(path).map_err(|e| VoxelError::Table(format!("{}: {e}", path.display())))
    };
    let builder = ParquetRecordBatchReaderBuilder::try_new(open(table)?).map_err(table_error)?;
    let wanted = ProjectionMask::columns(
        builder.parquet_schema(),
        COLUMNS.iter().map(|(name, _)| *name),
    );
    let batches = builder
        .with_projection(wanted)
        .build()
        .map_err(table_error)?;
    let payloads = open(updates_bin)?;
    let payload_bytes = payloads.metadata().map_err(table_error)?.len();
    Ok(Updates {
        batches,
        current: Vec::new(),
        next: 0,
        before: 0,
        payloads,
        payload_bytes,
        failed: false,
    })
}
