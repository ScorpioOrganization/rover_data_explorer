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

impl IngestError {
    /// The stable code of the error, stored in `<key>.failed.json` and shown by the UI as
    /// `errors.<code>`: `session_not_found` (the source is gone), `ingest_corrupt` (an entry or
    /// archive the readers cannot repair, an unknown record format), `ingest_io` (reading the
    /// source or writing the cache failed), `ingest_schema` (the message definitions), `ingest_write`
    /// (a table could not be written), `ingest_cancelled`, else `internal`.
    ///
    /// A voxel cache that cannot be written is none of these: the ingest succeeds and the entry
    /// has the warning `voxel_cache_failed`. Ingest in the UI (`POST /sessions/{key}/ingest`)
    /// builds it again; `rde ingest` does not, it answers `cache hit` for such a session.
    pub fn code(&self) -> &'static str {
        use rde_formats::FormatError;
        match self {
            IngestError::Format(FormatError::NotASession(_)) => "session_not_found",
            IngestError::Format(
                FormatError::UnknownFormat { .. }
                | FormatError::Corrupt { .. }
                | FormatError::Damaged { .. },
            ) => "ingest_corrupt",
            IngestError::Io(_)
            | IngestError::Format(FormatError::Io(_))
            | IngestError::Schema(rde_schema::SchemaError::Io(_)) => "ingest_io",
            IngestError::Schema(_) => "ingest_schema",
            IngestError::Parquet(_) => "ingest_write",
            IngestError::Cancelled => "ingest_cancelled",
            IngestError::Internal(_) => "internal",
        }
    }
}
