//! `manifest.yaml`, the session manifest of format v4 (docs/data-formats.md, "Format v4").

use std::fmt;
use std::io::Read;

use chrono::{DateTime, Utc};
use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer};

use crate::error::FormatError;
use crate::types::Source;

/// File name of the manifest. `manifest` is reserved: no file of that entry name is a topic
/// (`classify_file`).
pub const MANIFEST_FILE: &str = "manifest.yaml";

/// Newest manifest version this reader knows.
const MANIFEST_VERSION: u32 = 4;

/// Longest manifest that is read. The recorder writes about 250 bytes per entry.
const MAX_MANIFEST_BYTES: u64 = 4 << 20;

/// What the recorder wrote about a session.
#[derive(Debug, Clone, PartialEq)]
pub struct Manifest {
    pub format_version: u32,
    /// Git revision of the rover software the recorder was built from, `unknown` when it was not given.
    pub recorder_revision: String,
    pub rover_hostname: String,
    pub start_time_utc: DateTime<Utc>,
    /// IANA name, `UTC` when the rover did not know it.
    pub timezone: String,
    /// Offset of the rover's local time at the session start.
    pub utc_offset_s: i32,
    pub timer_period_s: f64,
    /// In file order.
    pub entries: Vec<ManifestEntry>,
}

/// The recorder settings of one entry.
#[derive(Debug, Clone, PartialEq)]
pub struct ManifestEntry {
    /// The config key, which names the files.
    pub name: String,
    pub topic: String,
    /// As written: `pkg/msg/Name`.
    pub full_type: String,
    pub queue_size: u32,
    pub reliable: bool,
    pub transient_local: bool,
    pub filter_period_s: Option<f64>,
    pub last_message_only: bool,
    pub compress: u8,
    /// `None` when the file has the empty string: the entry has no sync hook.
    pub sync_request_topic: Option<String>,
}

#[derive(Deserialize)]
struct VersionFile {
    manifest: VersionOnly,
}

#[derive(Deserialize)]
struct VersionOnly {
    format_version: u32,
}

#[derive(Deserialize)]
struct RawFile {
    manifest: RawManifest,
}

#[derive(Deserialize)]
struct RawManifest {
    recorder_revision: String,
    rover_hostname: String,
    start_time_utc: String,
    timezone: String,
    utc_offset_s: i32,
    timer_period_s: f64,
    #[serde(deserialize_with = "entries_in_order")]
    entries: Vec<(String, RawEntry)>,
}

#[derive(Deserialize)]
struct RawEntry {
    topic: String,
    #[serde(rename = "type")]
    full_type: String,
    queue_size: u32,
    reliable: bool,
    transient_local: bool,
    #[serde(default)]
    filter_period_s: Option<f64>,
    last_message_only: bool,
    compress: u8,
    #[serde(default)]
    sync_request_topic: String,
}

/// The `entries:` map in file order. Its keys are read as text, whatever scalar a plain key looks
/// like: the recorder does not quote an entry named `true` or `123`.
fn entries_in_order<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<(String, RawEntry)>, D::Error> {
    struct Entries;

    impl<'de> Visitor<'de> for Entries {
        type Value = Vec<(String, RawEntry)>;

        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("a map of entries")
        }

        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            let mut out = Vec::new();
            while let Some(entry) = map.next_entry()? {
                out.push(entry);
            }
            Ok(out)
        }
    }

    d.deserialize_map(Entries)
}

fn corrupt(reason: impl fmt::Display) -> FormatError {
    FormatError::Corrupt {
        entry: MANIFEST_FILE.to_string(),
        reason: reason.to_string(),
    }
}

/// Parses the bytes of `manifest.yaml`. A `format_version` above 4 is `UnknownFormat`, whatever
/// follows it; everything else that is not a version 4 manifest is `Corrupt`. Unknown keys are
/// ignored.
pub fn parse_manifest(bytes: &[u8]) -> Result<Manifest, FormatError> {
    let text = std::str::from_utf8(bytes).map_err(corrupt)?;
    let version = serde_yaml_ng::from_str::<VersionFile>(text)
        .map_err(corrupt)?
        .manifest
        .format_version;
    if version > MANIFEST_VERSION {
        return Err(FormatError::UnknownFormat {
            entry: MANIFEST_FILE.to_string(),
        });
    }
    if version < MANIFEST_VERSION {
        return Err(corrupt(format!("format_version {version} has no manifest")));
    }
    let raw = serde_yaml_ng::from_str::<RawFile>(text)
        .map_err(corrupt)?
        .manifest;
    let start_time_utc = DateTime::parse_from_rfc3339(&raw.start_time_utc)
        .map_err(|e| corrupt(format!("start_time_utc: {e}")))?
        .with_timezone(&Utc);
    Ok(Manifest {
        format_version: version,
        recorder_revision: raw.recorder_revision,
        rover_hostname: raw.rover_hostname,
        start_time_utc,
        timezone: raw.timezone,
        utc_offset_s: raw.utc_offset_s,
        timer_period_s: raw.timer_period_s,
        entries: raw
            .entries
            .into_iter()
            .map(|(name, e)| ManifestEntry {
                name,
                topic: e.topic,
                full_type: e.full_type,
                queue_size: e.queue_size,
                reliable: e.reliable,
                transient_local: e.transient_local,
                filter_period_s: e.filter_period_s,
                last_message_only: e.last_message_only,
                compress: e.compress,
                sync_request_topic: Some(e.sync_request_topic).filter(|t| !t.is_empty()),
            })
            .collect(),
    })
}

/// The bytes of a manifest from its reader. A manifest longer than 4 MiB is not one of the
/// recorder: it is cut there and does not parse.
pub fn read_manifest_bytes(reader: &mut dyn Read) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(MAX_MANIFEST_BYTES).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// The manifest of a session. `Ok(None)`: it has none (formats v1 to v3); `Corrupt`: it cannot be
/// parsed; `UnknownFormat`: its `format_version` is above 4.
pub fn read_manifest(source: &dyn Source) -> Result<Option<Manifest>, FormatError> {
    let entries = source.entries()?;
    let Some(entry) = entries.iter().find(|e| e.path == MANIFEST_FILE) else {
        return Ok(None);
    };
    let bytes = read_manifest_bytes(&mut source.open(entry)?)?;
    parse_manifest(&bytes).map(Some)
}
