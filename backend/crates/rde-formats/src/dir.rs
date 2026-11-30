//! A session stored as a directory.

use std::io::Read;
use std::path::{Component, Path};

use crate::error::FormatError;
use crate::names::{classify_file, parse_session_name};
use crate::source::mtime_ns;
use crate::types::{EntryInfo, EntryRole, Source, SourceInfo, SourceKind};

/// Session directory. Files are listed on every `entries()` call, sorted by relative path (bytes),
/// which is the storage order. Symlinks and other non regular files are not listed.
#[derive(Debug)]
pub struct DirSource {
    info: SourceInfo,
}

impl DirSource {
    pub fn open(path: &Path) -> Result<Self, FormatError> {
        let metadata = match std::fs::metadata(path) {
            Ok(metadata) => metadata,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(FormatError::NotASession(path.to_path_buf()));
            }
            Err(e) => return Err(e.into()),
        };
        if !metadata.is_dir() {
            return Err(FormatError::NotASession(path.to_path_buf()));
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| FormatError::NotASession(path.to_path_buf()))?
            .to_string();
        let parsed = parse_session_name(&name);
        let size_bytes = list_entries(path)?.iter().map(|e| e.size_bytes).sum();
        Ok(Self {
            info: SourceInfo {
                name,
                kind: SourceKind::Dir,
                size_bytes,
                index: parsed.map(|(index, _)| index),
                start_local: parsed.and_then(|(_, start)| start),
                path: path.to_path_buf(),
                mtime_ns: mtime_ns(&metadata),
            },
        })
    }
}

impl Source for DirSource {
    fn info(&self) -> &SourceInfo {
        &self.info
    }

    fn entries(&self) -> Result<Vec<EntryInfo>, FormatError> {
        list_entries(&self.info.path)
    }

    fn open(&self, entry: &EntryInfo) -> Result<Box<dyn Read + Send>, FormatError> {
        let relative = Path::new(&entry.path);
        if relative
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err(FormatError::Corrupt {
                entry: entry.path.clone(),
                reason: "path leaves the session".into(),
            });
        }
        Ok(Box::new(std::fs::File::open(
            self.info.path.join(relative),
        )?))
    }
}

/// Every regular file below `root`, sorted by relative path with `/` separators.
fn list_entries(root: &Path) -> Result<Vec<EntryInfo>, FormatError> {
    let mut entries = Vec::new();
    walk(root, "", &mut entries)?;
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(entries)
}

fn walk(dir: &Path, prefix: &str, out: &mut Vec<EntryInfo>) -> Result<(), FormatError> {
    for item in std::fs::read_dir(dir)? {
        let item = item?;
        let Some(name) = item.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let file_type = item.file_type()?;
        let relative = format!("{prefix}{name}");
        if file_type.is_dir() {
            walk(&item.path(), &format!("{relative}/"), out)?;
        } else if file_type.is_file() {
            let metadata = item.metadata()?;
            let (entry_name, role) = match classify_file(&relative) {
                Some((entry_name, role, _)) => (entry_name, role),
                None => (name, EntryRole::Other),
            };
            out.push(EntryInfo {
                path: relative,
                entry_name,
                role,
                size_bytes: metadata.len(),
                mtime_ns: mtime_ns(&metadata),
            });
        }
    }
    Ok(())
}

/// Used by `list_sessions`: the info of the session directory at `path`.
pub(crate) fn dir_info(path: &Path) -> Result<SourceInfo, FormatError> {
    Ok(DirSource::open(path)?.info)
}
