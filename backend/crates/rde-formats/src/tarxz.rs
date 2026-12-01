//! A session stored as a `.tar.xz` archive, streamed once in archive order (no temporary copy).

use std::cell::RefCell;
use std::io::{self, BufReader, Read};
use std::path::{Component, Path, PathBuf};

use xz2::bufread::XzDecoder;

use crate::error::FormatError;
use crate::names::classify_file;
use crate::source::archive_info;
use crate::types::{EntryInfo, EntryRole, Source, SourceInfo};

/// Read buffer between the file and the xz decoder.
const READ_BUFFER_BYTES: usize = 256 * 1024;

/// Opens the bytes of the archive file; called once per pass.
pub type Opener = Box<dyn Fn() -> io::Result<Box<dyn Read + Send>> + Send + Sync>;

/// What a pass does after the visitor looked at an entry.
enum Flow {
    Continue,
    /// Leave the pass without reading the rest of the archive (`open` found its entry).
    Stop,
}

/// Session archive `<name>.tar.xz`: one xz stream holding a ustar tar with a single top directory
/// (`<top>/`, then `<top>/<file>`). Every method that needs file names or bytes decodes the
/// stream from its start; `for_each_entry` is the one pass ingest makes.
pub struct TarXzSource {
    info: SourceInfo,
    opener: Opener,
}

impl TarXzSource {
    /// Stats the archive; nothing is decompressed (the `SourceInfo` comes from `archive_info`).
    pub fn open(path: &Path) -> Result<Self, FormatError> {
        let info = archive_info(path)?;
        let file: PathBuf = path.to_path_buf();
        Ok(Self::with_opener(
            info,
            Box::new(move || Ok(Box::new(std::fs::File::open(&file)?) as Box<dyn Read + Send>)),
        ))
    }

    /// Source over any byte stream; `opener` is called once per pass. The ingest uses it to
    /// count the compressed bytes it reads (progress, M1.12).
    pub fn with_opener(info: SourceInfo, opener: Opener) -> Self {
        Self { info, opener }
    }

    /// Decodes the archive once. `visit` gets every regular file below the top directory with its
    /// data. A damaged stream ends the pass with `Corrupt` after the entries before the damage.
    fn pass(
        &self,
        visit: &mut dyn FnMut(&EntryInfo, &mut dyn Read) -> Result<Flow, FormatError>,
    ) -> Result<(), FormatError> {
        let input = (self.opener)()?;
        let decoder = XzDecoder::new(BufReader::with_capacity(READ_BUFFER_BYTES, input));
        let mut archive = tar::Archive::new(decoder);
        let archive_name = self.info.name.as_str();
        let mut top_dir: Option<String> = None;
        for item in archive
            .entries()
            .map_err(|e| stream_error(archive_name, e))?
        {
            let mut entry = item.map_err(|e| stream_error(archive_name, e))?;
            let tar_path = entry
                .path()
                .map_err(|e| stream_error(archive_name, e))?
                .into_owned();
            let (top, relative) = split_top(&tar_path, archive_name)?;
            match &top_dir {
                None => top_dir = Some(top),
                Some(known) if *known == top => {}
                Some(_) => return Err(corrupt(archive_name, "more than one top directory")),
            }
            if !entry.header().entry_type().is_file() {
                continue;
            }
            let Some(relative) = relative else {
                return Err(corrupt(archive_name, "file outside the top directory"));
            };
            let mtime = entry
                .header()
                .mtime()
                .map_err(|e| stream_error(&relative, e))?;
            let info = entry_info(
                relative,
                entry.size(),
                i64::try_from(mtime)
                    .unwrap_or(i64::MAX)
                    .saturating_mul(1_000_000_000),
            );
            let damage = RefCell::new(None);
            let mut reader = DamageTap {
                inner: &mut entry,
                damage: &damage,
            };
            match visit(&info, &mut reader) {
                Ok(Flow::Continue) => {}
                Ok(Flow::Stop) => return Ok(()),
                Err(error) => {
                    return Err(match damage.into_inner() {
                        Some(reason) => corrupt(&info.path, &reason),
                        None => error,
                    });
                }
            }
        }
        // Read to the end of the xz stream: a cut footer or a bad checksum is found here.
        io::copy(&mut archive.into_inner(), &mut io::sink())
            .map_err(|e| stream_error(archive_name, e))?;
        Ok(())
    }
}

impl Source for TarXzSource {
    fn info(&self) -> &SourceInfo {
        &self.info
    }

    /// Lists the files; decompresses the whole archive (inspect only).
    fn entries(&self) -> Result<Vec<EntryInfo>, FormatError> {
        let mut entries = Vec::new();
        self.pass(&mut |entry, _| {
            entries.push(entry.clone());
            Ok(Flow::Continue)
        })?;
        Ok(entries)
    }

    /// Bytes of one file, read into memory by a pass up to that file (slow; tests and inspect).
    fn open(&self, entry: &EntryInfo) -> Result<Box<dyn Read + Send>, FormatError> {
        let mut found = None;
        self.pass(&mut |candidate, reader| {
            if candidate.path != entry.path {
                return Ok(Flow::Continue);
            }
            let mut bytes = Vec::new();
            reader.read_to_end(&mut bytes)?;
            found = Some(bytes);
            Ok(Flow::Stop)
        })?;
        match found {
            Some(bytes) => Ok(Box::new(io::Cursor::new(bytes))),
            None => Err(io::Error::new(
                io::ErrorKind::NotFound,
                format!("{} is not in the archive", entry.path),
            )
            .into()),
        }
    }

    fn for_each_entry(
        &self,
        visit: &mut dyn FnMut(&EntryInfo, &mut dyn Read) -> Result<(), FormatError>,
    ) -> Result<(), FormatError> {
        self.pass(&mut |entry, reader| visit(entry, reader).map(|()| Flow::Continue))
    }
}

/// Entry reader that remembers a damaged stream error, so a visitor that passes the `io::Error`
/// on as `FormatError::Io` still ends the pass with `Corrupt`.
struct DamageTap<'a, R> {
    inner: R,
    damage: &'a RefCell<Option<String>>,
}

impl<R: Read> Read for DamageTap<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.inner.read(buf).inspect_err(|e| {
            if is_damage(e) {
                *self.damage.borrow_mut() = Some(e.to_string());
            }
        })
    }
}

/// Errors of a cut or damaged stream (xz and tar report these kinds); anything else is I/O.
fn is_damage(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof
    )
}

fn corrupt(entry: &str, reason: &str) -> FormatError {
    FormatError::Corrupt {
        entry: entry.to_string(),
        reason: reason.to_string(),
    }
}

fn stream_error(entry: &str, error: io::Error) -> FormatError {
    if is_damage(&error) {
        corrupt(entry, &error.to_string())
    } else {
        FormatError::Io(error)
    }
}

/// Top directory name and the path below it (`None` for the top entry itself).
fn split_top(path: &Path, archive_name: &str) -> Result<(String, Option<String>), FormatError> {
    let mut names = Vec::new();
    for component in path.components() {
        match component {
            Component::Normal(name) => match name.to_str() {
                Some(name) => names.push(name),
                None => return Err(corrupt(archive_name, "path is not UTF-8")),
            },
            Component::CurDir => {}
            _ => return Err(corrupt(archive_name, "path leaves the session")),
        }
    }
    let Some((top, rest)) = names.split_first() else {
        return Err(corrupt(archive_name, "empty path"));
    };
    let relative = (!rest.is_empty()).then(|| rest.join("/"));
    Ok(((*top).to_string(), relative))
}

/// Same classification as `DirSource`: files of role `Other` use the file name as entry name.
fn entry_info(path: String, size_bytes: u64, mtime_ns: i64) -> EntryInfo {
    let (entry_name, role) = match classify_file(&path) {
        Some((entry_name, role, _)) => (entry_name, role),
        None => (
            path.rsplit('/').next().unwrap_or(&path).to_string(),
            EntryRole::Other,
        ),
    };
    EntryInfo {
        path,
        entry_name,
        role,
        size_bytes,
        mtime_ns,
    }
}

#[cfg(test)]
mod tests {
    use std::io::Read;
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;
    use crate::source::archive_info;

    struct Counting<R> {
        inner: R,
        bytes: Arc<AtomicU64>,
    }

    impl<R: Read> Read for Counting<R> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let n = self.inner.read(buf)?;
            self.bytes.fetch_add(n as u64, Ordering::SeqCst);
            Ok(n)
        }
    }

    #[test]
    fn for_each_opens_the_file_once() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/generated/archives")
            .read_dir()
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| {
                p.file_name().and_then(|n| n.to_str()).is_some_and(|n| {
                    n.starts_with("00000000000000000000_") && n.ends_with(".tar.xz")
                })
            })
            .unwrap();
        let info = archive_info(&path).unwrap();
        let opens = Arc::new(AtomicU64::new(0));
        let bytes = Arc::new(AtomicU64::new(0));
        let (opens_seen, bytes_seen, file) = (opens.clone(), bytes.clone(), path.clone());
        let source = TarXzSource::with_opener(
            info.clone(),
            Box::new(move || {
                opens_seen.fetch_add(1, Ordering::SeqCst);
                Ok(Box::new(Counting {
                    inner: std::fs::File::open(&file)?,
                    bytes: bytes_seen.clone(),
                }) as Box<dyn Read + Send>)
            }),
        );
        let mut visited = 0;
        source
            .for_each_entry(&mut |_, reader| {
                std::io::copy(reader, &mut std::io::sink())?;
                visited += 1;
                Ok(())
            })
            .unwrap();
        assert_eq!(visited, 6);
        assert_eq!(opens.load(Ordering::SeqCst), 1);
        assert_eq!(bytes.load(Ordering::SeqCst), info.size_bytes);
    }
}
