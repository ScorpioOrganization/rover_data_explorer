//! Opening a session by path, and the helpers every source shares.

use std::path::Path;
use std::time::UNIX_EPOCH;

use crate::dir::DirSource;
use crate::error::FormatError;
use crate::names::parse_session_name;
use crate::tarxz::TarXzSource;
use crate::types::{Source, SourceInfo, SourceKind};

const ARCHIVE_SUFFIX: &str = ".tar.xz";

/// Opens the session at `path`: a directory or a `.tar.xz` archive. Paths that end in `.partial`
/// or `.deleting`, files of other kinds and paths that do not exist are `NotASession`.
pub fn open_source(path: &Path) -> Result<Box<dyn Source>, FormatError> {
    let not_a_session = || FormatError::NotASession(path.to_path_buf());
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(not_a_session)?;
    if name.ends_with(".partial") || name.ends_with(".deleting") {
        return Err(not_a_session());
    }
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(not_a_session()),
        Err(e) => return Err(e.into()),
    };
    if metadata.is_dir() {
        Ok(Box::new(DirSource::open(path)?))
    } else if metadata.is_file() && name.ends_with(ARCHIVE_SUFFIX) {
        Ok(Box::new(TarXzSource::open(path)?))
    } else {
        Err(not_a_session())
    }
}

/// `SourceInfo` of a `.tar.xz` from `stat` alone, the archive is never opened:
/// the size of the file, its mtime, the file name without `.tar.xz`, index and start time from
/// that name.
pub(crate) fn archive_info(path: &Path) -> Result<SourceInfo, FormatError> {
    let not_a_session = || FormatError::NotASession(path.to_path_buf());
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(not_a_session)?;
    let name = file_name
        .strip_suffix(ARCHIVE_SUFFIX)
        .ok_or_else(not_a_session)?;
    let metadata = std::fs::metadata(path)?;
    if !metadata.is_file() {
        return Err(not_a_session());
    }
    let parsed = parse_session_name(name);
    Ok(SourceInfo {
        name: name.to_string(),
        kind: SourceKind::TarXz,
        size_bytes: metadata.len(),
        index: parsed.map(|(index, _)| index),
        start_local: parsed.and_then(|(_, start)| start),
        path: path.to_path_buf(),
        mtime_ns: mtime_ns(&metadata),
    })
}

/// Modification time in nanoseconds since the Unix epoch (0 when the platform has none).
pub(crate) fn mtime_ns(metadata: &std::fs::Metadata) -> i64 {
    let Ok(modified) = metadata.modified() else {
        return 0;
    };
    match modified.duration_since(UNIX_EPOCH) {
        Ok(after) => i64::try_from(after.as_nanos()).unwrap_or(i64::MAX),
        Err(before) => i64::try_from(before.duration().as_nanos()).map_or(i64::MIN, |n| -n),
    }
}
