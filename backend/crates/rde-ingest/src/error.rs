//! Error type of the crate.

/// Everything ingest and the cache directory can fail with.
#[derive(Debug, thiserror::Error)]
pub enum IngestError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("format error: {0}")]
    Format(#[from] rde_formats::FormatError),
    #[error("schema error: {0}")]
    Schema(#[from] rde_schema::SchemaError),
    /// Writing a table failed; the text comes from the parquet or arrow crate.
    #[error("parquet error: {0}")]
    Parquet(String),
    /// The caller asked to stop; not a failure of the data.
    #[error("ingest cancelled")]
    Cancelled,
    #[error("internal error: {0}")]
    Internal(String),
}
