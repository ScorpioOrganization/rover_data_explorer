//! Errors of the schema crate.

/// Everything that can go wrong while loading `.msg` files or semantics rules.
#[derive(Debug, thiserror::Error)]
pub enum SchemaError {
    /// A file or directory could not be read.
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    /// A line of a `.msg` file (or of a rules file) is malformed. `line` counts from 1.
    #[error("{file}:{line}: {reason}")]
    Parse {
        file: String,
        line: u32,
        reason: String,
    },
    /// A field names a message type the registry does not hold.
    #[error("{in_type}: field {field} has unknown type {ty}")]
    UnknownType {
        in_type: String,
        field: String,
        ty: String,
    },
    /// A semantics rules file is invalid; `file` is the path as given to `load`.
    #[error("{file}: {reason}")]
    Semantics { file: String, reason: String },
}
