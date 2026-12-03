//! Errors of the model crate.

/// Failure of a model operation. Later tasks add variants (`Template`); the server maps each to
/// an error `code` the UI translates.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ModelError {
    /// A string is not a valid [`FieldRef`](crate::FieldRef).
    #[error("bad field reference {input:?}: {reason}")]
    BadFieldRef { input: String, reason: String },
    /// A saved view or workspace has a version this build does not read. `what` is `view` or
    /// `workspace`.
    #[error("unsupported {what} version {found}")]
    UnsupportedVersion { what: &'static str, found: u32 },
    /// A request, view or workspace is malformed or out of range.
    #[error("invalid request: {0}")]
    InvalidRequest(String),
}
