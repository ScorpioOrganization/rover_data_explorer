//! DuckDB queries: ViewSpec to SQL, downsampling, alignment and conditions.
//!
//! A [`SessionQuery`] opens the Parquet cache of one ingested session as DuckDB views and answers
//! the query kinds of `interfaces.md` ("rde-query") as Arrow record batches whose schema
//! metadata keys are listed in [`meta`].

mod align;
mod area;
mod availability;
mod bins;
mod conditions;
mod events;
mod export;
mod fields;
mod frame;
pub mod hold;
pub mod intervals;
pub mod meta;
mod points;
mod records;
mod result;
mod run;
mod scene;
mod session;
mod summary;
mod table;
#[cfg(feature = "test-support")]
pub mod test_support;
mod timeline;
mod timeseries;

pub use export::export_file_name;
pub use rde_model::ExportFormat;
pub use scene::{JointsAt, PathPoints, PoseSample};
pub use session::{QueryOptions, SessionQuery};

/// Errors of a query. [`QueryError::code`] is the API error code (`errors.<code>` in the UI).
#[derive(thiserror::Error, Debug)]
pub enum QueryError {
    #[error("unknown entry {0}")]
    UnknownEntry(String),
    #[error("unknown field {0}")]
    UnknownField(String),
    #[error("unknown label {label} of enum field {field}")]
    UnknownEnumLabel { field: String, label: String },
    /// A condition value of the wrong type.
    #[error("bad value for {field}: {reason}")]
    BadValue { field: String, reason: String },
    /// `use_stamp` on a topic with `has_stamp` false (no header.stamp, no top level stamp).
    #[error("topic {0} has no header stamp")]
    NoStamp(String),
    /// Kinds and features of later milestones.
    #[error("unsupported: {0}")]
    Unsupported(String),
    #[error("invalid request: {0}")]
    InvalidRequest(String),
    /// A view of a `spec_version` this build does not read.
    #[error("{0}")]
    UnsupportedVersion(String),
    /// The session's schema.json is unreadable or does not fit the cache.
    #[error("session schema: {0}")]
    Schema(String),
    #[error("duckdb: {0}")]
    DuckDb(#[from] duckdb::Error),
    #[error("arrow: {0}")]
    Arrow(#[from] arrow::error::ArrowError),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
}

impl QueryError {
    /// The API error code.
    pub fn code(&self) -> &'static str {
        match self {
            QueryError::UnknownEntry(_) => "unknown_entry",
            QueryError::UnknownField(_) => "unknown_field",
            QueryError::UnknownEnumLabel { .. } => "unknown_enum_label",
            QueryError::BadValue { .. } => "bad_value",
            QueryError::NoStamp(_) => "no_stamp",
            QueryError::Unsupported(_) => "unsupported",
            QueryError::InvalidRequest(_) => "invalid_request",
            QueryError::UnsupportedVersion(_) => "unsupported_version",
            QueryError::Schema(_)
            | QueryError::DuckDb(_)
            | QueryError::Arrow(_)
            | QueryError::Io(_) => "internal",
        }
    }
}

impl From<rde_model::ModelError> for QueryError {
    fn from(e: rde_model::ModelError) -> Self {
        match e {
            rde_model::ModelError::UnsupportedVersion { .. } => {
                QueryError::UnsupportedVersion(e.to_string())
            }
            _ => QueryError::InvalidRequest(e.to_string()),
        }
    }
}
