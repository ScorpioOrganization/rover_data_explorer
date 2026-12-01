//! Reads one entry file: decode, detect the record format from the first bytes, read.

use std::io::{BufReader, Cursor, Read};
use std::sync::{Arc, Mutex, PoisonError};

use crate::decode::decoder_for;
use crate::error::FormatError;
use crate::formats::FormatRegistry;
use crate::types::{EntryInfo, FormatId, ReadReport, RecordSink};

/// How much of the decoded text detection sees.
const HEAD_LEN: usize = 4096;

/// What every file starts with: `data:\n  start_timestamp: <int>\n`.
const START_LINES: &[u8] = b"data:\n  start_timestamp: ";

/// Decodes `raw` (plain or zstd by the file name), peeks the first 4 KiB, detects the format
/// and reads the records into `sink`. Warnings of the decoder (a truncated zstd stream) are
/// appended to the report of a successful read; they are lost when the read fails.
///
/// An input no format detects is `Corrupt { reason: "empty file" }` when it is empty,
/// `Corrupt { reason: "header cut" }` when it is a proper prefix of
/// `data:\n  start_timestamp: <int>\n`, and `UnknownFormat` otherwise. A `Corrupt` error of the
/// format carries the entry path.
pub fn read_entry_from(
    entry: &EntryInfo,
    raw: Box<dyn Read + Send>,
    registry: &FormatRegistry,
    sink: &mut dyn RecordSink,
) -> Result<(FormatId, ReadReport), FormatError> {
    let decoder_warnings = Arc::new(Mutex::new(Vec::new()));
    let mut decoded = decoder_for(entry).decode(raw, Arc::clone(&decoder_warnings));

    let mut head = Vec::with_capacity(HEAD_LEN);
    // `take` stops at HEAD_LEN, so a long file is not read here beyond the head.
    (&mut decoded)
        .take(HEAD_LEN as u64)
        .read_to_end(&mut head)?;

    let Some(format) = registry.detect(&head) else {
        return Err(undetected(entry, &head));
    };
    let mut input = BufReader::new(Cursor::new(head).chain(decoded));
    let mut report = format.read(&mut input, sink).map_err(|e| match e {
        FormatError::Corrupt {
            entry: name,
            reason,
        } if name.is_empty() => FormatError::Corrupt {
            entry: entry.path.clone(),
            reason,
        },
        other => other,
    })?;
    report.warnings.extend(
        decoder_warnings
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .drain(..),
    );
    Ok((format.id(), report))
}

/// Why no format detects `head` (the whole decoded input when it is shorter than 4 KiB).
fn undetected(entry: &EntryInfo, head: &[u8]) -> FormatError {
    let corrupt = |reason: &str| FormatError::Corrupt {
        entry: entry.path.clone(),
        reason: reason.to_string(),
    };
    if head.is_empty() {
        corrupt("empty file")
    } else if head.len() < HEAD_LEN && is_cut_start(head) {
        corrupt("header cut")
    } else {
        FormatError::UnknownFormat {
            entry: entry.path.clone(),
        }
    }
}

/// A proper prefix of `data:\n  start_timestamp: <int>\n`: the text before the digits, or that
/// text followed by an integer without its newline.
fn is_cut_start(head: &[u8]) -> bool {
    match head.strip_prefix(START_LINES) {
        None => START_LINES.starts_with(head),
        Some(digits) => {
            let digits = digits.strip_prefix(b"-").unwrap_or(digits);
            digits.iter().all(u8::is_ascii_digit)
        }
    }
}
