//! Types and traits shared by sources, decoders and record formats (interfaces.md "rde-formats").
//! Implementations live in their own modules.

use std::io::Read;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::FormatError;

/// How a session is stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    Dir,
    TarXz,
}

/// What is known about a session without reading its records.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SourceInfo {
    /// Session name, e.g. `00000000000000000003_2026-08-08_12:58:01` (without `.tar.xz`).
    pub name: String,
    pub kind: SourceKind,
    /// Sum of the file sizes of a directory, size of the archive file for a `.tar.xz`.
    #[ts(type = "number")]
    pub size_bytes: u64,
    /// Leading number of the name.
    #[ts(type = "number | null")]
    pub index: Option<u64>,
    /// Start time from the name (rover local time).
    pub start_local: Option<chrono::NaiveDateTime>,
    pub path: PathBuf,
    /// Modification time of the directory or archive, nanoseconds since the Unix epoch.
    #[ts(type = "number")]
    pub mtime_ns: i64,
}

/// Role of a file of a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum EntryRole {
    Main,
    Backup,
    /// Any file that is not `<name>.yaml[.zst]` or `<name>.backup.yaml[.zst]`.
    Other,
}

/// One file of a session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EntryInfo {
    /// Relative to the session, e.g. `robot_pose.yaml.zst`.
    pub path: String,
    /// Recorder entry name, e.g. `robot_pose`; the file name for role `Other`.
    pub entry_name: String,
    pub role: EntryRole,
    pub size_bytes: u64,
    pub mtime_ns: i64,
}

/// A recorded session as named files, whatever it is stored in.
pub trait Source: Send + Sync {
    fn info(&self) -> &SourceInfo;
    fn entries(&self) -> Result<Vec<EntryInfo>, FormatError>;
    fn open(&self, entry: &EntryInfo) -> Result<Box<dyn Read + Send>, FormatError>;
    /// Every file once, in storage order: sorted by path for a dir, archive order for an archive.
    /// Archives override this with a single streaming pass.
    fn for_each_entry(
        &self,
        visit: &mut dyn FnMut(&EntryInfo, &mut dyn Read) -> Result<(), FormatError>,
    ) -> Result<(), FormatError> {
        for entry in self.entries()? {
            let mut reader = self.open(&entry)?;
            visit(&entry, &mut reader)?;
        }
        Ok(())
    }
}

/// A decoded value of one record.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Int(i64),
    UInt(u64),
    Float(f64),
    Text(String),
    Char(u32),
    /// Flow or block list of numbers (any numeric type).
    NumList(Vec<f64>),
    BoolList(Vec<bool>),
    /// Numeric list whose elements are all integers 0..=255 (`uint8[]` payloads).
    Bytes(Vec<u8>),
    /// List of strings or messages.
    List(Vec<Value>),
    /// Fields in the order of the file (random, never rely on it).
    Map(Vec<(String, Value)>),
}

impl Value {
    /// The value at a dotted path through `Map` values (`pose.position.x`); the empty path is the
    /// value itself. `None` when a segment is missing or a non map value is in the way.
    pub fn get(&self, path: &str) -> Option<&Value> {
        if path.is_empty() {
            return Some(self);
        }
        let mut current = self;
        for segment in path.split('.') {
            match current {
                Value::Map(fields) => {
                    current = &fields.iter().find(|(name, _)| name == segment)?.1;
                }
                _ => return None,
            }
        }
        Some(current)
    }
}

/// One message of an entry.
#[derive(Debug, Clone, PartialEq)]
pub struct RawRecord {
    pub recv_ns: i64,
    pub value: Value,
}

/// Identifier of a record format, e.g. `rdm-yaml-v3`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FormatId(pub &'static str);

/// How sure a format is that it can read a file, from its first bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Detection {
    No,
    Maybe,
    Yes,
}

/// First lines of an entry file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileHeader {
    pub start_ns: i64,
    pub type_name: Option<String>,
    pub format: FormatId,
}

pub trait RecordSink {
    fn header(&mut self, header: FileHeader);
    fn record(&mut self, record: RawRecord);
}

/// A stream ended early.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecodeWarning {
    TruncatedStream { decoded_bytes: u64 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FormatWarning {
    /// Last record dropped by the cut tail rule (data-formats.md quirk 5).
    CutTail {
        records_kept: u64,
    },
    BadRecord {
        index: u64,
        line: u64,
        reason: String,
    },
    Stream(DecodeWarning),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadReport {
    pub records: u64,
    pub warnings: Vec<FormatWarning>,
}

/// Where decoders put their warnings.
pub type WarningSink = Arc<Mutex<Vec<FormatWarning>>>;

/// Bytes of one entry, decoded.
pub trait StreamDecoder: Send + Sync {
    fn accepts(&self, entry: &EntryInfo) -> bool;
    fn decode(&self, raw: Box<dyn Read + Send>, warnings: WarningSink) -> Box<dyn Read + Send>;
}

/// Records of one entry.
pub trait RecordFormat: Send + Sync {
    fn id(&self) -> FormatId;
    fn detect(&self, head: &[u8]) -> Detection;
    fn read(
        &self,
        input: &mut dyn std::io::BufRead,
        sink: &mut dyn RecordSink,
    ) -> Result<ReadReport, FormatError>;
}
