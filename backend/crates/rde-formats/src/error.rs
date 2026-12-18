//! Error type of the whole crate.

use std::path::PathBuf;

/// Everything a source, decoder or format can fail with.
#[derive(Debug, thiserror::Error)]
pub enum FormatError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    /// The path is not a session (`rde inspect` prints this text).
    #[error("not a session: {}", .0.display())]
    NotASession(PathBuf),
    /// No record format recognizes the entry.
    #[error("unknown format of entry {entry}")]
    UnknownFormat { entry: String },
    /// The entry or archive is damaged beyond what the readers repair.
    #[error("corrupt {entry}: {reason}")]
    Corrupt { entry: String, reason: String },
    /// The stream of an archive ends early or is damaged; the files before `entry` were read.
    /// `garbled`: the stream holds wrong bytes, so the last file read before the damage may hold
    /// some too. False for a cut stream, where everything before the cut is right.
    #[error("damaged archive at {entry}: {reason}")]
    Damaged {
        entry: String,
        reason: String,
        garbled: bool,
    },
}
