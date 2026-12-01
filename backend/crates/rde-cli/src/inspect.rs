//! `rde inspect`: what is in a session, without writing a cache. Every file is listed once in
//! storage order with its role, whether the pick rule reads it, the detected record format, the
//! number of records and the warnings the ingest would report for it.

use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, sync_channel};

use anyhow::Result;
use clap::Args;
use rde_formats::{
    EntryInfo, EntryRole, FileHeader, FormatError, FormatRegistry, RawRecord, ReadReport,
    RecordSink, Source, SourceInfo, SourceKind, open_source, pick_entries, pick_notes,
    read_entry_from,
};
use rde_ingest::entry_warnings;
use rde_model::SessionWarning;
use serde::{Deserialize, Serialize};

/// Size of the chunks the bytes of a file travel in.
const CHUNK_BYTES: usize = 1 << 20;

/// Chunks in flight between the pass over the source and the reader of one file.
const CHUNKS_IN_FLIGHT: usize = 2;

/// Format id of the files without a `type:` line (the session warning `old_format`).
const OLD_FORMAT: &str = "rdm-yaml-v1";

#[derive(Debug, Clone, Args)]
pub struct InspectArgs {
    /// Session directory or `.tar.xz` archive
    pub path: PathBuf,
    /// Print JSON instead of one text line per file
    #[arg(long)]
    pub json: bool,
    /// Schema directory (default `$RDE_SCHEMAS_DIR`, else `/usr/share/rde/schemas`). Accepted for
    /// symmetry with `rde ingest`; inspect reads the format layer only and does not use it.
    #[arg(long)]
    pub schemas: Option<PathBuf>,
}

/// The source part of an inspection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InspectSource {
    pub name: String,
    pub kind: SourceKind,
    pub size_bytes: u64,
    pub index: Option<u64>,
    pub start_local: Option<chrono::NaiveDateTime>,
}

/// One file of the session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InspectEntry {
    pub entry_name: String,
    /// Relative to the session, as stored.
    pub path: String,
    pub role: EntryRole,
    pub size_bytes: u64,
    /// The file the ingest reads for its entry name.
    pub picked: bool,
    /// Detected record format; `None` for a file that is no entry or cannot be read.
    pub format: Option<String>,
    /// Records the reader kept; `None` for a file that is no entry or cannot be read.
    pub records: Option<u64>,
    pub warnings: Vec<SessionWarning>,
}

/// The result of `rde inspect`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Inspection {
    pub source: InspectSource,
    /// Every file in storage order.
    pub entries: Vec<InspectEntry>,
    /// Warnings of the session as a whole.
    pub notes: Vec<SessionWarning>,
}

/// A sink that drops the records; inspect needs the report only.
struct Discard;

impl RecordSink for Discard {
    fn header(&mut self, _header: FileHeader) {}
    fn record(&mut self, _record: RawRecord) {}
}

/// The bytes of one file as the pass sends them; the end of the channel is the end of the file.
struct ChannelReader {
    rx: Receiver<io::Result<Vec<u8>>>,
    chunk: Vec<u8>,
    pos: usize,
}

impl Read for ChannelReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        while self.pos == self.chunk.len() {
            match self.rx.recv() {
                Ok(Ok(chunk)) => {
                    self.chunk = chunk;
                    self.pos = 0;
                }
                Ok(Err(e)) => return Err(e),
                Err(_) => return Ok(0),
            }
        }
        let n = buf.len().min(self.chunk.len() - self.pos);
        buf[..n].copy_from_slice(&self.chunk[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

/// Reads up to `buf.len()` bytes; fewer only at the end of the input.
fn read_full(reader: &mut dyn Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(filled)
}

/// What reading one file gave: the format id and the report, or why it cannot be read.
type ReadResult = Result<(String, ReadReport), FormatError>;

/// Reads one file from a stream that is not `Send` (the pass over an archive hands out
/// `&mut dyn Read`): a worker thread runs the reader on 1 MiB chunks, so the file is never held
/// whole.
fn read_streamed(
    entry: &EntryInfo,
    reader: &mut dyn Read,
    formats: &FormatRegistry,
) -> Result<ReadResult, FormatError> {
    let (tx, rx) = sync_channel(CHUNKS_IN_FLIGHT);
    let channel = ChannelReader {
        rx,
        chunk: Vec::new(),
        pos: 0,
    };
    let result = std::thread::scope(|scope| {
        let worker = scope.spawn(move || {
            read_entry_from(entry, Box::new(channel), formats, &mut Discard)
                .map(|(format, report)| (format.0.to_string(), report))
        });
        // The chunks flow until the end of the file, an error of the stream, or a worker that
        // stopped reading (an unreadable file: the rest of it is not needed).
        loop {
            let mut chunk = vec![0; CHUNK_BYTES];
            match read_full(reader, &mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    chunk.truncate(n);
                    if tx.send(Ok(chunk)).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = tx.send(Err(io::Error::new(e.kind(), e.to_string())));
                    break;
                }
            }
        }
        drop(tx);
        match worker.join() {
            Ok(result) => result,
            Err(panic) => std::panic::resume_unwind(panic),
        }
    });
    match result {
        // The disk or the archive stream failed, not the data of this file.
        Err(FormatError::Io(e)) => Err(FormatError::Io(e)),
        other => Ok(other),
    }
}

/// Inspects `source`: reads every entry file once (an archive in a single pass) and applies the
/// pick rule to the listing.
pub fn inspect(source: &dyn Source) -> Result<Inspection, FormatError> {
    let formats = FormatRegistry::with_defaults();
    let mut infos: Vec<EntryInfo> = Vec::new();
    let mut reads: Vec<Option<ReadResult>> = Vec::new();
    source.for_each_entry(&mut |entry, reader| {
        let read = if entry.role == EntryRole::Other {
            None
        } else {
            Some(read_streamed(entry, reader, &formats)?)
        };
        infos.push(entry.clone());
        reads.push(read);
        Ok(())
    })?;

    let picked = pick_entries(&infos);
    let notes = pick_notes(&infos);
    let mut entries = Vec::with_capacity(infos.len());
    // Picked entries in the v1 format; the server counts its v1 topics the same way.
    let mut old_format: u32 = 0;
    for (info, read) in infos.iter().zip(reads) {
        let is_picked = picked.iter().any(|p| p.path == info.path);
        let (format, records, warnings) = match read {
            None => (None, None, Vec::new()),
            Some(read) => {
                let (format, report) = match read {
                    Ok((format, report)) => (Some(format), Ok(report)),
                    Err(error) => (None, Err(error)),
                };
                let records = report.as_ref().ok().map(|r| r.records);
                // The pick notes describe the file the ingest reads, not its sibling.
                let used_notes: &[_] = if is_picked { &notes } else { &[] };
                let warnings = entry_warnings(&report, used_notes, &info.entry_name);
                (format, records, warnings)
            }
        };
        if is_picked && format.as_deref() == Some(OLD_FORMAT) {
            old_format = old_format.saturating_add(1);
        }
        entries.push(InspectEntry {
            entry_name: info.entry_name.clone(),
            path: info.path.clone(),
            role: info.role,
            size_bytes: info.size_bytes,
            picked: is_picked,
            format,
            records,
            warnings,
        });
    }
    let mut session_notes = Vec::new();
    if old_format > 0 {
        session_notes.push(SessionWarning {
            code: "old_format".to_string(),
            count: old_format,
            detail: String::new(),
        });
    }
    let SourceInfo {
        name,
        kind,
        size_bytes,
        index,
        start_local,
        ..
    } = source.info().clone();
    Ok(Inspection {
        source: InspectSource {
            name,
            kind,
            size_bytes,
            index,
            start_local,
        },
        entries,
        notes: session_notes,
    })
}

/// `code`, `code=detail` and ` xN` when it occurred more than once, joined by `, `.
pub(crate) fn warnings_text(warnings: &[SessionWarning]) -> String {
    warnings
        .iter()
        .map(|w| {
            let mut text = w.code.clone();
            if !w.detail.is_empty() {
                text.push('=');
                text.push_str(&w.detail);
            }
            if w.count > 1 {
                text.push_str(&format!(" x{}", w.count));
            }
            text
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// One line per file: path, role, `picked` or `skipped`, format, records, size, warnings.
fn write_text(inspection: &Inspection, out: &mut dyn Write) -> io::Result<()> {
    let width = inspection
        .entries
        .iter()
        .map(|e| e.path.len())
        .max()
        .unwrap_or(0);
    for e in &inspection.entries {
        let role = match e.role {
            EntryRole::Main => "main",
            EntryRole::Backup => "backup",
            EntryRole::Other => "other",
        };
        let format = e.format.as_deref().unwrap_or("-");
        let records = e.records.map_or_else(|| "-".to_string(), |r| r.to_string());
        let picked = if e.picked { "picked" } else { "skipped" };
        write!(
            out,
            "{:<width$}  {role:<6} {picked:<7} {format:<12} {records:>8} records {:>10} B",
            e.path, e.size_bytes
        )?;
        if !e.warnings.is_empty() {
            write!(out, "  warnings: {}", warnings_text(&e.warnings))?;
        }
        writeln!(out)?;
    }
    for note in &inspection.notes {
        writeln!(out, "note: {}", warnings_text(std::slice::from_ref(note)))?;
    }
    Ok(())
}

/// Runs `rde inspect`: prints the inspection of `args.path` to `out`.
pub fn run(args: &InspectArgs, out: &mut dyn Write) -> Result<()> {
    let source = open_source(&args.path)?;
    let inspection = inspect(source.as_ref())?;
    if args.json {
        serde_json::to_writer_pretty(&mut *out, &inspection)?;
        writeln!(out)?;
    } else {
        write_text(&inspection, out)?;
    }
    Ok(())
}
