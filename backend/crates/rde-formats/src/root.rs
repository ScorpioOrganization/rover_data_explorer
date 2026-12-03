//! Finding sessions below the data directory.

use std::collections::BTreeSet;
use std::path::Path;

use crate::dir::dir_info;
use crate::error::FormatError;
use crate::names::parse_session_name;
use crate::source::archive_info;
use crate::types::SourceInfo;

/// Deepest folder level a session is looked for: `a/b/c/<session>` is found, a session one level
/// deeper is not.
pub const MAX_SCAN_DEPTH: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SourceWarning {
    /// A session directory next to the archive of the same name (archiving was interrupted):
    /// the archive is used. `dir` is relative to the data dir, like `relative_path`.
    LeftoverDirectory { dir: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionCandidate {
    pub info: SourceInfo,
    /// Path of the session directory or archive file below the data dir, `/` separated.
    pub relative_path: String,
    pub warnings: Vec<SourceWarning>,
}

/// Sessions below `data_dir`, sorted by `relative_path`.
///
/// A directory named like a session is a session (it is not searched further); so is a
/// `<session>.tar.xz` file. `*.tar.xz.partial`, `*.deleting` and symlinks are skipped, any other
/// directory is searched down to `MAX_SCAN_DEPTH` levels. When a directory and an archive of the
/// same name are in one folder, the archive is the candidate and carries `LeftoverDirectory`.
pub fn list_sessions(data_dir: &Path) -> Result<Vec<SessionCandidate>, FormatError> {
    list_sessions_hooked(data_dir, &|_| {})
}

/// `list_sessions` with a hook called for every folder after it was read and before its entries
/// are looked at (tests remove entries there to imitate the recorder deleting sessions).
pub(crate) fn list_sessions_hooked(
    data_dir: &Path,
    hook: &dyn Fn(&Path),
) -> Result<Vec<SessionCandidate>, FormatError> {
    // The data dir must be searchable, not only listable: with mode `r--` its names can be read
    // but every candidate would be skipped as unreadable, which would hide the cause behind an
    // empty list. Looking up `.` in it needs the search permission.
    std::fs::metadata(data_dir.join("."))?;
    let mut found = Vec::new();
    scan(data_dir, "", 1, hook, &mut found)?;
    found.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(found)
}

fn scan(
    dir: &Path,
    prefix: &str,
    depth: usize,
    hook: &dyn Fn(&Path),
    found: &mut Vec<SessionCandidate>,
) -> Result<(), FormatError> {
    // names of the session directories and of the archives (without `.tar.xz`) of this folder
    let mut dirs = BTreeSet::new();
    let mut archives = BTreeSet::new();
    let mut folders = Vec::new();
    for item in std::fs::read_dir(dir)? {
        let Some(item) = skip_vanished(item.map_err(FormatError::from))? else {
            continue;
        };
        let Some(name) = item.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if name.ends_with(".deleting") || name.ends_with(".partial") {
            continue;
        }
        let Some(file_type) = skip_vanished(item.file_type().map_err(FormatError::from))? else {
            continue;
        };
        if file_type.is_dir() {
            if parse_session_name(&name).is_some() {
                dirs.insert(name);
            } else if depth < MAX_SCAN_DEPTH {
                folders.push(name);
            }
        } else if file_type.is_file()
            && let Some(stem) = name.strip_suffix(".tar.xz")
            && parse_session_name(stem).is_some()
        {
            archives.insert(stem.to_string());
        }
    }
    hook(dir);
    for stem in &archives {
        let relative_path = format!("{prefix}{stem}.tar.xz");
        let path = dir.join(format!("{stem}.tar.xz"));
        let Some(info) = skip_unreadable(&path, skip_vanished(archive_info(&path)))? else {
            continue;
        };
        let warnings = if dirs.contains(stem) {
            vec![SourceWarning::LeftoverDirectory {
                dir: format!("{prefix}{stem}"),
            }]
        } else {
            Vec::new()
        };
        found.push(SessionCandidate {
            info,
            relative_path,
            warnings,
        });
    }
    for name in dirs.iter().filter(|name| !archives.contains(*name)) {
        let path = dir.join(name);
        let Some(info) = skip_unreadable(&path, skip_vanished(dir_info(&path)))? else {
            continue;
        };
        found.push(SessionCandidate {
            info,
            relative_path: format!("{prefix}{name}"),
            warnings: Vec::new(),
        });
    }
    for name in folders {
        let folder = dir.join(&name);
        let scanned = skip_vanished(scan(
            &folder,
            &format!("{prefix}{name}/"),
            depth + 1,
            hook,
            found,
        ));
        skip_unreadable(&folder, scanned)?;
    }
    Ok(())
}

/// A folder or candidate below the data dir that cannot be read (permission denied, a broken
/// disk) is skipped with a log line, so one foreign folder (`lost+found` of a USB disk) does not
/// hide every other session. Only the data dir itself must be readable and searchable: its own
/// errors (`read_dir`, reading its entries, the search probe of `list_sessions_hooked`) are
/// returned.
fn skip_unreadable<T>(
    path: &Path,
    result: Result<Option<T>, FormatError>,
) -> Result<Option<T>, FormatError> {
    match result {
        Err(FormatError::Io(e)) => {
            tracing::warn!("skipping {}: cannot read it: {e}", path.display());
            Ok(None)
        }
        other => other,
    }
}

/// The data dir is live: the recorder deletes old sessions and renames archived ones. A
/// candidate that disappeared (or stopped being a file or directory) between `read_dir` and the
/// next look at it is skipped, `Ok(None)`; every other error is kept.
fn skip_vanished<T>(result: Result<T, FormatError>) -> Result<Option<T>, FormatError> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(FormatError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(FormatError::NotASession(_)) => Ok(None),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: &str = "00000000000000000007_2026-11-29_10_00_00";

    /// The hook runs after a folder is read and before its entries are looked at, which is where
    /// the recorder can delete or rename them in real life.
    #[test]
    fn entries_that_vanish_during_the_scan_are_skipped() {
        let tmp = tempfile::tempdir().unwrap();
        let keep = "00000000000000000009_2026-11-29_10_00_00";
        std::fs::create_dir_all(tmp.path().join(keep)).unwrap();
        std::fs::write(tmp.path().join(format!("{S}.tar.xz")), b"x").unwrap();
        let other = "00000000000000000008_2026-11-29_10_00_00";
        std::fs::create_dir_all(tmp.path().join(other)).unwrap();
        std::fs::create_dir_all(tmp.path().join("folder").join(S)).unwrap();
        let removed = std::cell::Cell::new(false);
        let found = list_sessions_hooked(tmp.path(), &|dir| {
            if dir == tmp.path() && !removed.replace(true) {
                std::fs::remove_file(dir.join(format!("{S}.tar.xz"))).unwrap();
                std::fs::remove_dir_all(dir.join(other)).unwrap();
                std::fs::remove_dir_all(dir.join("folder")).unwrap();
            }
        })
        .unwrap();
        assert!(removed.get());
        let paths: Vec<&str> = found.iter().map(|c| c.relative_path.as_str()).collect();
        assert_eq!(paths, [keep]);
    }

    #[test]
    fn other_io_errors_still_fail_the_listing() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(list_sessions_hooked(&tmp.path().join("missing"), &|_| {}).is_err());
    }
}
