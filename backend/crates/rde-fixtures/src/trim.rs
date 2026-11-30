//! Trimmed excerpts of real sessions (`rde-fixtures trim`).

use std::path::Path;

use anyhow::{Context, bail};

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
        let limit = i128::from(start) + (seconds * 1e9) as i128;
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
