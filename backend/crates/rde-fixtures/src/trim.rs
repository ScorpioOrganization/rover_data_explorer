//! Trimmed excerpts of real sessions (`rde-fixtures trim`).

use std::path::Path;

use anyhow::{Context, bail};
use serde_json::{Map, Value, json};

/// Start of a record: the line `  - timestamp: <ns>`.
const RECORD_PREFIX: &[u8] = b"  - timestamp: ";
/// Header lines.
const START_PREFIX: &[u8] = b"  start_timestamp: ";
const TYPE_PREFIX: &[u8] = b"  type: \"";

/// What one trimmed file holds.
#[derive(Clone, Debug, PartialEq)]
pub struct FileSummary {
    /// File name inside the session directory.
    pub name: String,
    pub bytes_in: u64,
    pub bytes_out: u64,
    /// Records in the input (lines starting with `  - timestamp: `).
    pub records_in: u64,
    /// Records in the output.
    pub records_kept: u64,
    /// `start_timestamp` of the header, when the file has one.
    pub start_ns: Option<i64>,
    /// `type:` of the header (formats v2 and v3).
    pub type_name: Option<String>,
    /// Receive time of the first and the last kept record.
    pub first_recv_ns: Option<i64>,
    pub last_recv_ns: Option<i64>,
}

/// What `trim_session` wrote, one entry per file in byte sorted name order.
#[derive(Clone, Debug, PartialEq)]
pub struct TrimSummary {
    pub files: Vec<FileSummary>,
}

/// Copies every file of the session directory `input` into `output` (created when missing), each
/// cut after the last record whose `timestamp` is at most `start_timestamp + seconds`.
///
/// A record starts at a line beginning with `  - timestamp: ` and ends where the next one starts
/// (or at the end of the file), so the kept part is a byte for byte prefix of the input. Files
/// without records (header only, or anything else) are copied whole. The main file and its backup
/// are trimmed independently. Only plain files are read: a `.zst` file is an error.
pub fn trim_session(input: &Path, output: &Path, seconds: f64) -> anyhow::Result<TrimSummary> {
    let mut names = Vec::new();
    for item in std::fs::read_dir(input).with_context(|| format!("reading {}", input.display()))? {
        let item = item?;
        let name = item
            .file_name()
            .into_string()
            .map_err(|name| anyhow::anyhow!("file name is not UTF-8: {name:?}"))?;
        if name.ends_with(".zst") {
            bail!("trim reads plain .yaml only: {name}");
        }
        if !item.file_type()?.is_file() {
            bail!("not a regular file: {name}");
        }
        names.push(name);
    }
    names.sort();
    std::fs::create_dir_all(output)?;
    let mut files = Vec::with_capacity(names.len());
    for name in names {
        let bytes = std::fs::read(input.join(&name))?;
        let (kept, summary) =
            trim_bytes(&name, &bytes, seconds).with_context(|| format!("trimming {name}"))?;
        std::fs::write(output.join(&name), kept)?;
        files.push(summary);
    }
    Ok(TrimSummary { files })
}

/// The kept prefix of one file and what it holds.
fn trim_bytes<'a>(
    name: &str,
    bytes: &'a [u8],
    seconds: f64,
) -> anyhow::Result<(&'a [u8], FileSummary)> {
    let mut start_ns = None;
    let mut type_name = None;
    // (offset of the record, receive time)
    let mut records: Vec<(usize, i64)> = Vec::new();
    let mut offset = 0;
    for line in bytes.split_inclusive(|&b| b == b'\n') {
        let text = line.strip_suffix(b"\n").unwrap_or(line);
        if let Some(rest) = text.strip_prefix(RECORD_PREFIX) {
            let recv_ns = parse_ns(rest).with_context(|| "bad record timestamp")?;
            records.push((offset, recv_ns));
        } else if records.is_empty() {
            if let Some(rest) = text.strip_prefix(START_PREFIX) {
                start_ns = Some(parse_ns(rest).with_context(|| "bad start_timestamp")?);
            } else if let Some(rest) = text.strip_prefix(TYPE_PREFIX) {
                let rest = rest.strip_suffix(b"\"").unwrap_or(rest);
                type_name = Some(String::from_utf8_lossy(rest).into_owned());
            }
        }
        offset += line.len();
    }
    let end_of = |i: usize| records.get(i + 1).map_or(bytes.len(), |&(next, _)| next);
    let (kept_len, kept_records) = if records.is_empty() {
        (bytes.len(), &records[..0])
    } else {
        let start = start_ns.context("records but no start_timestamp in the header")?;
        // i128 so that `--seconds 1e9` (everything) cannot overflow.
        let limit = i128::from(start).saturating_add((seconds * 1e9) as i128);
        match records.iter().rposition(|&(_, t)| i128::from(t) <= limit) {
            Some(last) => (end_of(last), &records[..=last]),
            None => (records[0].0, &records[..0]),
        }
    };
    let summary = FileSummary {
        name: name.to_string(),
        bytes_in: bytes.len() as u64,
        bytes_out: kept_len as u64,
        records_in: records.len() as u64,
        records_kept: kept_records.len() as u64,
        start_ns,
        type_name,
        first_recv_ns: kept_records.first().map(|&(_, t)| t),
        last_recv_ns: kept_records.last().map(|&(_, t)| t),
    };
    Ok((&bytes[..kept_len], summary))
}

fn parse_ns(text: &[u8]) -> anyhow::Result<i64> {
    let text = std::str::from_utf8(text)?;
    Ok(text.trim_end_matches('\r').parse()?)
}

/// `rde-fixtures trim --seconds <s> <in_session_dir> <out_session_dir>`: copies every file of
/// `input` up to the last record at most `seconds` after its start into `output`.
pub fn run_trim(input: &Path, output: &Path, seconds: f64) -> anyhow::Result<()> {
    trim_session(input, output, seconds).map(|_| ())
}

/// `<name>.expected.json` of a data dir of real (trimmed) sessions, the same schema as the
/// generated cases: per session `kind`, `listed`, `source_warnings`, `files` and per entry the
/// facts of its main file (`<name>.yaml`), counted with the record boundary rule. The fields only
/// a generator knows (`records_written`, `full_type`, `decoded_bytes`) are null. `first_values`
/// holds, for `robot_pose`, the first record of the first session that has one, as parsed from the
/// text (`recv_ns`, `start_ns` and a few leaves), so tests can check a value read by the real
/// parser against the bytes of the file.
pub fn real_expected(root: &Path, case: &str) -> anyhow::Result<Value> {
    let mut session_names = Vec::new();
    for item in std::fs::read_dir(root)? {
        let item = item?;
        if item.file_type()?.is_dir() {
            session_names.push(item.file_name().to_string_lossy().into_owned());
        }
    }
    session_names.sort();
    let mut sessions = Map::new();
    let mut first_values = Map::new();
    for session in &session_names {
        let dir = root.join(session);
        let mut file_names = Vec::new();
        for item in std::fs::read_dir(&dir)? {
            file_names.push(item?.file_name().to_string_lossy().into_owned());
        }
        file_names.sort();
        let mut files = Vec::new();
        let mut entries = Map::new();
        for name in &file_names {
            let bytes = std::fs::read(dir.join(name))?;
            files.push(json!({ "path": name, "size_bytes": bytes.len() }));
            let Some(entry) = name.strip_suffix(".yaml") else {
                continue;
            };
            if entry.ends_with(".backup") {
                continue;
            }
            let (_, file) = trim_bytes(name, &bytes, f64::INFINITY)?;
            let format = match (&file.type_name, file.records_in, has_flow_list(&bytes)) {
                (None, _, _) => "rdm-yaml-v1",
                (Some(_), 0, _) | (Some(_), _, true) => "rdm-yaml-v3",
                (Some(_), _, false) => "rdm-yaml-v2",
            };
            let twin = format!("{entry}.backup.yaml");
            entries.insert(
                entry.to_string(),
                json!({
                    "files": [twin, name],
                    "picked": name,
                    "picked_role": "main",
                    "pick_reason": "main",
                    "format": format,
                    "type_name": file.type_name,
                    "full_type": null,
                    "start_ns": file.start_ns,
                    "records_written": null,
                    "records_read": file.records_in,
                    "records_kept": file.records_in,
                    "cut_tail": false,
                    "truncated_stream": false,
                    "unreadable": null,
                    "decoded_bytes": null,
                    "first_recv_ns": file.first_recv_ns,
                    "last_recv_ns": file.last_recv_ns,
                    "payload_sha256": null,
                    "expected_timing": null,
                }),
            );
            if entry == "robot_pose" && file.records_in > 0 && !first_values.contains_key(entry) {
                first_values.insert(entry.to_string(), first_pose_values(&bytes)?);
            }
        }
        sessions.insert(
            session.clone(),
            json!({
                "kind": "dir",
                "listed": true,
                "source_warnings": [],
                "files": files,
                "entries": entries,
            }),
        );
    }
    Ok(json!({
        "case": case,
        "generator_version": 1,
        "sessions": sessions,
        "first_values": first_values,
    }))
}

/// A v3 style primitive array (`key: [1, 2]`) somewhere in the file.
fn has_flow_list(bytes: &[u8]) -> bool {
    bytes.windows(3).any(|w| w == b": [")
}

/// `recv_ns`, `start_ns` and the pose leaves the tests check, of the first record of a
/// `PoseStamped` file.
fn first_pose_values(bytes: &[u8]) -> anyhow::Result<Value> {
    let leaves = first_record_leaves(bytes)?;
    let (recv_ns, start_ns) = (leaves.recv_ns, leaves.start_ns);
    let mut out = Map::new();
    out.insert("recv_ns".to_string(), json!(recv_ns));
    for key in [
        "pose.position.x",
        "header.frame_id",
        "header.stamp.sec",
        "header.stamp.nanosec",
    ] {
        let raw = leaves
            .leaves
            .iter()
            .find(|(path, _)| path == key)
            .map(|(_, raw)| raw.as_str())
            .with_context(|| format!("no leaf {key}"))?;
        out.insert(key.to_string(), leaf_value(raw));
    }
    out.insert("start_ns".to_string(), json!(start_ns));
    Ok(Value::Object(out))
}

struct FirstRecord {
    start_ns: i64,
    recv_ns: i64,
    /// `(dotted path, raw text after "key: ")` of the scalar leaves, in file order.
    leaves: Vec<(String, String)>,
}

/// The first record of a plain file, read with the indentation rules of the emitter (message
/// fields at indent 6, two more per level). Array elements (`- ` lines) are skipped.
fn first_record_leaves(bytes: &[u8]) -> anyhow::Result<FirstRecord> {
    let text = std::str::from_utf8(bytes)?;
    let mut start_ns = None;
    let mut recv_ns = None;
    let mut leaves = Vec::new();
    let mut stack: Vec<String> = Vec::new();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("  start_timestamp: ") {
            start_ns = Some(rest.parse()?);
        } else if let Some(rest) = line.strip_prefix("  - timestamp: ") {
            if recv_ns.is_some() {
                break;
            }
            recv_ns = Some(rest.parse()?);
        } else if recv_ns.is_some() && line.starts_with("      ") {
            let indent = line.len() - line.trim_start().len();
            let body = line.trim_start();
            if body.starts_with('-') {
                continue;
            }
            stack.truncate((indent - 6) / 2);
            let (key, value) = body.split_once(':').context("line without a colon")?;
            match value.trim_start() {
                "" => stack.push(key.to_string()),
                value => {
                    let path = stack
                        .iter()
                        .map(String::as_str)
                        .chain([key])
                        .collect::<Vec<_>>();
                    leaves.push((path.join("."), value.to_string()));
                }
            }
        }
    }
    Ok(FirstRecord {
        start_ns: start_ns.context("no start_timestamp")?,
        recv_ns: recv_ns.context("no record")?,
        leaves,
    })
}

/// A quoted string as a JSON string, an integer or a float as a JSON number, anything else as text.
fn leaf_value(raw: &str) -> Value {
    if let Some(quoted) = raw.strip_prefix('"').and_then(|r| r.strip_suffix('"')) {
        json!(quoted)
    } else if let Ok(int) = raw.parse::<i64>() {
        json!(int)
    } else if let Ok(float) = raw.parse::<f64>() {
        json!(float)
    } else {
        json!(raw)
    }
}
