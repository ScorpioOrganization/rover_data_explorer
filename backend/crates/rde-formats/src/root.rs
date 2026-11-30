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
    let mut found = Vec::new();
    scan(data_dir, "", 1, &mut found)?;
    found.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(found)
}

fn scan(
    dir: &Path,
    prefix: &str,
    depth: usize,
    found: &mut Vec<SessionCandidate>,
) -> Result<(), FormatError> {
    // names of the session directories and of the archives (without `.tar.xz`) of this folder
    let mut dirs = BTreeSet::new();
    let mut archives = BTreeSet::new();
    let mut folders = Vec::new();
    for item in std::fs::read_dir(dir)? {
        let item = item?;
        let Some(name) = item.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if name.ends_with(".deleting") || name.ends_with(".partial") {
            continue;
        }
        let file_type = item.file_type()?;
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
    for stem in &archives {
        let relative_path = format!("{prefix}{stem}.tar.xz");
        let info = archive_info(&dir.join(format!("{stem}.tar.xz")))?;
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
        let info = dir_info(&dir.join(name))?;
        found.push(SessionCandidate {
            info,
            relative_path: format!("{prefix}{name}"),
            warnings: Vec::new(),
        });
    }
    for name in folders {
        scan(
            &dir.join(&name),
            &format!("{prefix}{name}/"),
            depth + 1,
            found,
        )?;
    }
    Ok(())
}
