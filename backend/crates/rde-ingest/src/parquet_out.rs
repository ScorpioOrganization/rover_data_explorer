//! Writing the tables of one entry to `tables/<table>.parquet` (zstd), one row group per batch.

use std::collections::BTreeMap;
use std::fs::File;

use arrow::record_batch::RecordBatch;
use parquet::arrow::ArrowWriter;
use parquet::basic::{Compression, ZstdLevel};
use parquet::file::properties::WriterProperties;

use crate::cache::SessionCache;
use crate::error::IngestError;

pub(crate) fn parquet_err(e: impl std::fmt::Display) -> IngestError {
    IngestError::Parquet(e.to_string())
}

/// How every table file of the cache is written.
pub(crate) fn writer_properties() -> WriterProperties {
    WriterProperties::builder()
        .set_compression(Compression::ZSTD(ZstdLevel::default()))
        .build()
}

/// The open table files of one entry below `cache` (`tables/<table>.parquet`).
pub(crate) struct TableWriters {
    cache: SessionCache,
    writers: BTreeMap<String, ArrowWriter<File>>,
}

impl TableWriters {
    pub(crate) fn new(cache: SessionCache) -> Self {
        Self {
            cache,
            writers: BTreeMap::new(),
        }
    }

    /// Appends `batch` to the file of `table` (created with the batch's schema on its first
    /// batch) and closes the row group, so nothing stays buffered in the writer.
    pub(crate) fn write(&mut self, table: &str, batch: &RecordBatch) -> Result<(), IngestError> {
        let writer = match self.writers.get_mut(table) {
            Some(writer) => writer,
            None => {
                let path = self.cache.table_path(table);
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let writer = ArrowWriter::try_new(
                    File::create(&path)?,
                    batch.schema(),
                    Some(writer_properties()),
                )
                .map_err(parquet_err)?;
                self.writers.entry(table.to_string()).or_insert(writer)
            }
        };
        writer.write(batch).map_err(parquet_err)?;
        writer.flush().map_err(parquet_err)?;
        Ok(())
    }

    /// Writes the footers of every file.
    pub(crate) fn close(self) -> Result<(), IngestError> {
        for (_, writer) in self.writers {
            writer.close().map_err(parquet_err)?;
        }
        Ok(())
    }
}
