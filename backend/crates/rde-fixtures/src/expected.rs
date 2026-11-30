//! The truth files of the generated cases: the in memory model of one case (sessions, files,
//! expectations), its `<case>.expected.json` and its writer.
//!
//! Every field of the JSON is described in `fixtures/generated/README.md`.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::tarxz::write_tar_xz;

/// Version of the `expected.json` layout (`generator_version`).
pub const GENERATOR_VERSION: u32 = 1;

/// What the format layer and the ingest must find for one entry of a session.
#[derive(Clone, Debug, Serialize)]
pub struct EntryExpected {
    /// Every file of the entry, byte sorted (`x.backup.yaml` before `x.yaml`).
    pub files: Vec<String>,
    /// The file that is read: the main file, or the backup when the main one is missing/shorter.
    pub picked: String,
    /// `main` or `backup`.
    pub picked_role: String,
    /// `main`, `main_missing`, `main_shorter` or `plain_and_zst`.
    pub pick_reason: String,
    /// `rdm-yaml-v1`, `rdm-yaml-v2`, `rdm-yaml-v3` or null (no complete header).
    pub format: Option<String>,
    /// Short type name of the header (null in v1).
    pub type_name: Option<String>,
    /// Full ROS type the generator used.
    pub full_type: Option<String>,
    /// `start_timestamp` of the header.
    pub start_ns: Option<i64>,
    /// Records the generator emitted (complete or cut).
    pub records_written: u64,
    /// Records the format layer returns (complete ones).
    pub records_read: u64,
    /// Rows the ingest keeps (below `records_read` only for `single_record_fewer_fields`).
    pub records_kept: u64,
    /// The cut tail warning must be reported.
    pub cut_tail: bool,
    /// The zstd stream ends early (unterminated frame or cut): the truncated stream warning.
    pub truncated_stream: bool,
    /// Why the entry cannot be read at all (`header cut`, `empty file`), else null.
    pub unreadable: Option<String>,
    /// zstd entries: bytes a tolerant streaming decoder returns.
    pub decoded_bytes: Option<u64>,
    /// Receive time of the first kept record, null when none.
    pub first_recv_ns: Option<i64>,
    /// Receive time of the last kept record, null when none.
    pub last_recv_ns: Option<i64>,
    /// Voxel entries: sha256 (hex) of each record's `data` bytes, in order.
    pub payload_sha256: Option<Vec<String>>,
    /// Timing case: the class the ingest must find.
    pub expected_timing: Option<ExpectedTiming>,
}

/// Result of the topic timing rules (spec "Topic timing", M1.11) on the generated records.
#[derive(Clone, Debug, Serialize)]
pub struct ExpectedTiming {
    /// `periodic` or `on_change`.
    pub class: String,
    /// Median of the positive intervals in seconds for `periodic`, null for `on_change`.
    pub median_interval_s: Option<f64>,
    /// `data` or `semantics`.
    pub decided_by: String,
    /// Intervals below zero (receive clock steps back).
    pub backwards_steps: u64,
}

/// What a name in a data dir is on disk.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Dir,
    TarXz,
}

/// One name in the data dir of a case: a session directory, an archive, or something that is
/// not a session.
#[derive(Clone, Debug)]
pub struct Session {
    /// The name on disk.
    pub name: String,
    /// Null in the JSON for a plain file that is not a session (`readme.txt`).
    pub kind: Option<Kind>,
    /// Whether the source lists it as a session.
    pub listed: bool,
    /// Warnings of the source (`leftover_directory`).
    pub source_warnings: Vec<String>,
    /// Archives: name of the top directory inside the archive.
    pub top_dir: Option<String>,
    /// Files below the session, relative path to bytes (byte sorted by the map).
    pub files: BTreeMap<String, Vec<u8>>,
    /// Entries that the source lists (listed sessions only).
    pub entries: BTreeMap<String, EntryExpected>,
    /// Bytes of a file written as is (a cut archive, a plain file).
    pub raw: Option<Vec<u8>>,
    /// Modification time of the tar members.
    pub mtime_s: u64,
    /// An archive that is cut to this fraction of its bytes after it is written (`.partial`).
    pub cut: Option<f64>,
}

impl Session {
    /// A session directory that is listed.
    pub fn dir(name: &str) -> Self {
        Self {
            name: name.to_string(),
            kind: Some(Kind::Dir),
            listed: true,
            source_warnings: Vec::new(),
            top_dir: None,
            files: BTreeMap::new(),
            entries: BTreeMap::new(),
            raw: None,
            mtime_s: 0,
            cut: None,
        }
    }

    /// An archive that is built from the files added to it.
    pub fn archive(name: &str, top_dir: &str, mtime_s: u64) -> Self {
        Self {
            kind: Some(Kind::TarXz),
            top_dir: Some(top_dir.to_string()),
            mtime_s,
            ..Self::dir(name)
        }
    }

    /// A `.partial` archive: the archive of these files, cut to `fraction` of its bytes. Not
    /// listed, and its files are not listed either.
    pub fn partial_archive(name: &str, top_dir: &str, mtime_s: u64, fraction: f64) -> Self {
        Self {
            listed: false,
            cut: Some(fraction),
            ..Self::archive(name, top_dir, mtime_s)
        }
    }

    /// A file written as is that is not listed (`.partial` archive, `readme.txt`).
    pub fn raw_file(name: &str, kind: Option<Kind>, bytes: Vec<u8>) -> Self {
        Self {
            kind,
            listed: false,
            raw: Some(bytes),
            ..Self::dir(name)
        }
    }

    /// Not listed (leftover, `.deleting`, not a session).
    pub fn unlisted(mut self) -> Self {
        self.listed = false;
        self
    }

    /// Adds the files and the expectation of one entry.
    pub fn add_entry(&mut self, name: &str, built: crate::entries::Built) {
        for (path, bytes) in built.files {
            self.files.insert(path, bytes);
        }
        self.entries.insert(name.to_string(), built.expected);
    }

    /// Adds a file that belongs to no entry (`manifest.yaml`, a stray file).
    pub fn add_file(&mut self, path: &str, bytes: Vec<u8>) {
        self.files.insert(path.to_string(), bytes);
    }
}

/// One generated case: the names of a data dir, in the order they are listed in the JSON.
#[derive(Clone, Debug)]
pub struct Case {
    pub name: String,
    pub sessions: Vec<Session>,
}

#[derive(Serialize)]
struct FileJson<'a> {
    path: &'a str,
    size_bytes: u64,
}

#[derive(Serialize)]
struct SessionJson<'a> {
    kind: Option<Kind>,
    listed: bool,
    source_warnings: &'a [String],
    #[serde(skip_serializing_if = "Option::is_none")]
    top_dir: Option<&'a str>,
    files: Vec<FileJson<'a>>,
    entries: &'a BTreeMap<String, EntryExpected>,
}

#[derive(Serialize)]
struct CaseJson<'a> {
    case: &'a str,
    generator_version: u32,
    sessions: BTreeMap<&'a str, SessionJson<'a>>,
}

impl Case {
    pub fn new(name: &str) -> Self {
        Self {
            name: name.to_string(),
            sessions: Vec::new(),
        }
    }

    /// `<case>.expected.json`: pretty printed, keys in a fixed order, ends with a newline.
    pub fn expected_json(&self) -> String {
        let sessions = self
            .sessions
            .iter()
            .map(|s| {
                let files = s
                    .files
                    .iter()
                    .filter(|_| s.cut.is_none())
                    .map(|(path, bytes)| FileJson {
                        path,
                        size_bytes: bytes.len() as u64,
                    })
                    .collect();
                (
                    s.name.as_str(),
                    SessionJson {
                        kind: s.kind,
                        listed: s.listed,
                        source_warnings: &s.source_warnings,
                        top_dir: s.top_dir.as_deref(),
                        files,
                        entries: &s.entries,
                    },
                )
            })
            .collect();
        let json = CaseJson {
            case: &self.name,
            generator_version: GENERATOR_VERSION,
            sessions,
        };
        let mut text = serde_json::to_string_pretty(&json).expect("expected.json serializes");
        text.push('\n');
        text
    }

    /// Writes `<root>/<case>/` (the data dir, replaced when it exists, except for a `README.md`
    /// in it, which is hand written and kept) and `<root>/<case>.expected.json`; returns the
    /// data dir.
    pub fn write(&self, root: &Path) -> io::Result<PathBuf> {
        let dir = root.join(&self.name);
        let readme = std::fs::read(dir.join("README.md")).ok();
        if dir.exists() {
            std::fs::remove_dir_all(&dir)?;
        }
        std::fs::create_dir_all(&dir)?;
        if let Some(bytes) = readme {
            std::fs::write(dir.join("README.md"), bytes)?;
        }
        for session in &self.sessions {
            write_session(&dir, session)?;
        }
        std::fs::write(
            root.join(format!("{}.expected.json", self.name)),
            self.expected_json(),
        )?;
        Ok(dir)
    }
}

fn write_session(dir: &Path, session: &Session) -> io::Result<()> {
    let target = dir.join(&session.name);
    if let Some(bytes) = &session.raw {
        return std::fs::write(target, bytes);
    }
    match session.kind {
        Some(Kind::TarXz) => {
            // The archive is packed from a staging directory next to it, removed afterwards.
            let stage = dir.join(format!(".stage-{}.tmp", session.name));
            write_files(&stage, session)?;
            let top = session.top_dir.as_deref().unwrap_or(&session.name);
            let result = write_tar_xz(&stage, &target, top, session.mtime_s);
            std::fs::remove_dir_all(&stage)?;
            result?;
            if let Some(fraction) = session.cut {
                let bytes = std::fs::read(&target)?;
                let keep = (bytes.len() as f64 * fraction) as usize;
                std::fs::write(&target, &bytes[..keep])?;
            }
            Ok(())
        }
        _ => write_files(&target, session),
    }
}

fn write_files(target: &Path, session: &Session) -> io::Result<()> {
    std::fs::create_dir_all(target)?;
    for (path, bytes) in &session.files {
        std::fs::write(target.join(path), bytes)?;
    }
    Ok(())
}
