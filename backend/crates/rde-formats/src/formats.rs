//! Record formats v1 to v3 of rdm-yaml and the registry that picks one per file
//! (data-formats.md "Format versions"; v4 is in `formats_v4.rs`). The formats share one parser
//! core (`crate::yaml`); they differ in the header (v1 has no `type:` line) and in detection.
//!
//! Both list styles (block and flow) are accepted by every version, so a wrong v2 or v3 guess
//! never misreads data.

use std::io::BufRead;

use crate::error::FormatError;
use crate::formats_v4::RdmYamlV4;
use crate::types::{Detection, FormatId, ReadReport, RecordFormat, RecordSink};
use crate::yaml::{Dialect, FORMAT_VERSION_LINE, TypeLine, read_rdm_yaml};

/// rdm-yaml without a `type:` line in the header (first sessions, March 2026).
#[derive(Debug, Clone, Copy, Default)]
pub struct RdmYamlV1;

/// rdm-yaml with a `type:` line; lists of primitives as block lists.
#[derive(Debug, Clone, Copy, Default)]
pub struct RdmYamlV2;

/// rdm-yaml with a `type:` line; lists of primitives as flow lists.
#[derive(Debug, Clone, Copy, Default)]
pub struct RdmYamlV3;

impl RecordFormat for RdmYamlV1 {
    fn id(&self) -> FormatId {
        FormatId("rdm-yaml-v1")
    }

    fn detect(&self, head: &[u8]) -> Detection {
        match Head::parse(head) {
            Some(head) if head.third_line == b"  messages:" => Detection::Yes,
            _ => Detection::No,
        }
    }

    fn read(
        &self,
        input: &mut dyn BufRead,
        sink: &mut dyn RecordSink,
    ) -> Result<ReadReport, FormatError> {
        read_rdm_yaml(input, sink, self.id(), TypeLine::Absent, Dialect::Legacy)
    }
}

impl RecordFormat for RdmYamlV2 {
    fn id(&self) -> FormatId {
        FormatId("rdm-yaml-v2")
    }

    fn detect(&self, head: &[u8]) -> Detection {
        if has_v4_marker(head) {
            return Detection::No;
        }
        let Some(head) = Head::parse(head).filter(Head::has_type) else {
            return Detection::No;
        };
        let (flow, block) = list_styles(head.rest);
        if flow {
            Detection::No
        } else if block {
            Detection::Yes
        } else {
            Detection::Maybe
        }
    }

    fn read(
        &self,
        input: &mut dyn BufRead,
        sink: &mut dyn RecordSink,
    ) -> Result<ReadReport, FormatError> {
        read_rdm_yaml(input, sink, self.id(), TypeLine::Present, Dialect::Legacy)
    }
}

impl RecordFormat for RdmYamlV3 {
    fn id(&self) -> FormatId {
        FormatId("rdm-yaml-v3")
    }

    fn detect(&self, head: &[u8]) -> Detection {
        if has_v4_marker(head) {
            return Detection::No;
        }
        let Some(head) = Head::parse(head).filter(Head::has_type) else {
            return Detection::No;
        };
        let (flow, block) = list_styles(head.rest);
        if block {
            Detection::No
        } else if flow {
            Detection::Yes
        } else {
            Detection::Maybe
        }
    }

    fn read(
        &self,
        input: &mut dyn BufRead,
        sink: &mut dyn RecordSink,
    ) -> Result<ReadReport, FormatError> {
        read_rdm_yaml(input, sink, self.id(), TypeLine::Present, Dialect::Legacy)
    }
}

/// The first bytes of a file, once they start with `data:\n  start_timestamp: <int>\n`.
struct Head<'a> {
    /// The third line without its newline (it may be cut by the end of the head).
    third_line: &'a [u8],
    /// Everything after the start timestamp line, third line included.
    rest: &'a [u8],
}

impl<'a> Head<'a> {
    fn parse(head: &'a [u8]) -> Option<Self> {
        let rest = head.strip_prefix(START_PREFIX)?;
        let digits = rest.iter().position(|&b| b == b'\n')?;
        if !is_int(&rest[..digits]) {
            return None;
        }
        let rest = &rest[digits + 1..];
        let end = rest.iter().position(|&b| b == b'\n').unwrap_or(rest.len());
        Some(Head {
            third_line: &rest[..end],
            rest,
        })
    }

    fn has_type(&self) -> bool {
        self.third_line.starts_with(b"  type: \"")
    }
}

/// Whether the line after the `type:` line is `  format_version: 4`, the marker of format v4
/// (`formats_v4.rs`). By the rules below a v4 head would also look like v2 or v3 (a `type:` line,
/// lists), so v2 and v3 say `No` to it.
pub(crate) fn has_v4_marker(head: &[u8]) -> bool {
    let Some(head) = Head::parse(head).filter(Head::has_type) else {
        return false;
    };
    let mut lines = head.rest.split(|&b| b == b'\n');
    lines.next();
    lines.next() == Some(FORMAT_VERSION_LINE)
}

const START_PREFIX: &[u8] = b"data:\n  start_timestamp: ";

fn is_int(text: &[u8]) -> bool {
    let digits = text.strip_prefix(b"-").unwrap_or(text);
    !digits.is_empty() && digits.iter().all(u8::is_ascii_digit)
}

/// Whether some line of `text` is a flow list line and whether some is a block list line of
/// primitives; returns `(flow, block)`.
fn list_styles(text: &[u8]) -> (bool, bool) {
    let mut flow = false;
    let mut block = false;
    for line in text.split(|&b| b == b'\n') {
        flow = flow || is_flow_line(line);
        block = block || is_block_primitive_line(line);
        if flow && block {
            break;
        }
    }
    (flow, block)
}

/// `^ +[A-Za-z_][A-Za-z0-9_]*: \[`
fn is_flow_line(line: &[u8]) -> bool {
    let indent = line.iter().take_while(|&&b| b == b' ').count();
    let Some(rest) = line.get(indent..).filter(|_| indent > 0) else {
        return false;
    };
    let Some((&first, tail)) = rest.split_first() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == b'_') {
        return false;
    }
    let name = tail
        .iter()
        .take_while(|&&b| b.is_ascii_alphanumeric() || b == b'_')
        .count();
    tail[name..].starts_with(b": [")
}

/// `^ +- (-?[0-9]|nan|-nan|inf|-inf|true|false|0x)`
fn is_block_primitive_line(line: &[u8]) -> bool {
    let indent = line.iter().take_while(|&&b| b == b' ').count();
    let Some(element) = line
        .get(indent..)
        .filter(|_| indent > 0)
        .and_then(|rest| rest.strip_prefix(b"- "))
    else {
        return false;
    };
    let digits = element.strip_prefix(b"-").unwrap_or(element);
    digits.first().is_some_and(u8::is_ascii_digit)
        || [&b"nan"[..], b"-nan", b"inf", b"-inf", b"true", b"false"]
            .iter()
            .any(|word| element.starts_with(word))
}

/// Every record format; picks one per file by its first bytes.
pub struct FormatRegistry {
    /// Oldest first: on a tie of detections the later (newer) format wins.
    formats: Vec<Box<dyn RecordFormat>>,
}

impl FormatRegistry {
    /// rdm-yaml v1 to v4.
    pub fn with_defaults() -> Self {
        FormatRegistry {
            formats: vec![
                Box::new(RdmYamlV1),
                Box::new(RdmYamlV2),
                Box::new(RdmYamlV3),
                Box::new(RdmYamlV4),
            ],
        }
    }

    /// The format with the best detection of `head` (the first 4 KiB of the decoded file); the
    /// newer format wins a tie; `None` when every format says `No`.
    pub fn detect(&self, head: &[u8]) -> Option<&dyn RecordFormat> {
        let mut best: Option<(u8, &dyn RecordFormat)> = None;
        for format in &self.formats {
            let rank = match format.detect(head) {
                Detection::No => continue,
                Detection::Maybe => 1,
                Detection::Yes => 2,
            };
            if best.is_none_or(|(best_rank, _)| rank >= best_rank) {
                best = Some((rank, format.as_ref()));
            }
        }
        best.map(|(_, format)| format)
    }
}

impl Default for FormatRegistry {
    fn default() -> Self {
        Self::with_defaults()
    }
}
