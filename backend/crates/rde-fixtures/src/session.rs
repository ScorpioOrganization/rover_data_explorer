//! The files of one entry (topic) of a session: `DataManager::SaverPack` of
//! the recorder sources.

use std::path::Path;

use crate::emit::{header, record};
use crate::val::{FormatVersion, Val};
use crate::zst::{zstd_frames, zstd_standalone_frame};

/// How an entry is stored (`topics.<name>.compress` of the recorder config).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Compression {
    /// `compress: 0`: `<name>.yaml`.
    Plain,
    /// `compress: 1..19`: `<name>.yaml.zst`, zstd at that level.
    Zstd { level: i32 },
}

/// One entry of the recorder config as it shapes the files.
#[derive(Clone, Debug, PartialEq)]
pub struct EntrySpec {
    /// The config key, which names the files (not the topic or the type).
    pub name: String,
    pub version: FormatVersion,
    /// Short type name for the `type:` line of v2 and v3, ignored by v1.
    pub type_name: Option<String>,
    /// `start_timestamp`: the recorder clock when the file was created, ns since the epoch.
    pub start_ns: i64,
    pub compression: Compression,
    /// `last_message_only`: the file holds the header plus the latest record only.
    pub last_only: bool,
}

impl EntrySpec {
    /// `<name>.yaml` or `<name>.yaml.zst`.
    pub fn file_name(&self) -> String {
        format!("{}.yaml{}", self.name, self.extension())
    }

    /// `<name>.backup.yaml` or `<name>.backup.yaml.zst`, the twin written through the
    /// `StreamSplitter` (`replace_extension(".backup.yaml")` on `<name>.yaml`).
    pub fn backup_file_name(&self) -> String {
        format!("{}.backup.yaml{}", self.name, self.extension())
    }

    fn extension(&self) -> &'static str {
        match self.compression {
            Compression::Plain => "",
            Compression::Zstd { .. } => ".zst",
        }
    }

    fn header(&self) -> String {
        header(self.version, self.start_ns, self.type_name.as_deref())
    }
}

/// The bytes of `<name>.yaml[.zst]` exactly as the recorder writes them for these records
/// (`(recv_ns, message)` in write order).
///
/// - Plain: the header, then every record.
/// - zstd: one frame flushed after the header and after every record, ended only when
///   `clean_end` (the node stopped cleanly; otherwise the frame stays open as after a crash).
/// - `last_only`: the header plus the last record (the header alone without records); with zstd
///   one standalone frame holding them, whatever `clean_end` says.
pub fn entry_bytes(spec: &EntrySpec, records: &[(i64, Val)], clean_end: bool) -> Vec<u8> {
    let head = spec.header();
    if spec.last_only {
        let mut text = head;
        if let Some((recv_ns, message)) = records.last() {
            text += &record(spec.version, *recv_ns, message);
        }
        return match spec.compression {
            Compression::Plain => text.into_bytes(),
            Compression::Zstd { level } => zstd_standalone_frame(text.as_bytes(), level),
        };
    }
    let mut chunks = Vec::with_capacity(records.len() + 1);
    chunks.push(head);
    chunks.extend(
        records
            .iter()
            .map(|(recv_ns, message)| record(spec.version, *recv_ns, message)),
    );
    match spec.compression {
        Compression::Plain => chunks.concat().into_bytes(),
        Compression::Zstd { level } => {
            let slices: Vec<&[u8]> = chunks.iter().map(String::as_bytes).collect();
            zstd_frames(&slices, level, clean_end)
        }
    }
}

/// Writes the main file and its backup twin (byte identical) of one entry into `session_dir`,
/// which is created when missing.
pub fn write_entry(
    session_dir: &Path,
    spec: &EntrySpec,
    records: &[(i64, Val)],
    clean_end: bool,
) -> std::io::Result<()> {
    std::fs::create_dir_all(session_dir)?;
    let bytes = entry_bytes(spec, records, clean_end);
    std::fs::write(session_dir.join(spec.file_name()), &bytes)?;
    std::fs::write(session_dir.join(spec.backup_file_name()), &bytes)
}
