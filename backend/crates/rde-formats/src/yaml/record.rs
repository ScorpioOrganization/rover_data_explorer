//! Header, record splitting, bad records and the cut tail rule (data-formats.md quirk 5,
//! interfaces.md "Cut tail rule", decision 0015).

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::io::BufRead;

use super::block::parse_value;
use super::lines::{Ending, Lines};
use super::{Dialect, ParseError};
use crate::error::FormatError;
use crate::types::{FileHeader, FormatId, FormatWarning, RawRecord, ReadReport, RecordSink, Value};

/// Whether the header has a `type:` line (v2 to v4) or not (v1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TypeLine {
    Absent,
    Present,
}

/// Every record starts with a line beginning with exactly this.
const RECORD_START: &[u8] = b"  - timestamp: ";
const MESSAGE_LINE: &[u8] = b"    message:";
/// The per file marker of format v4.
pub(crate) const FORMAT_VERSION_LINE: &[u8] = b"  format_version: 4";

/// Reads the header and every record of one rdm-yaml file into `sink`. `Dialect::V4` also needs
/// the line `  format_version: 4` between `type:` and `messages:` (and `TypeLine::Present`).
///
/// A record that fails to parse and is followed by another record is skipped with
/// `BadRecord`. The last record is kept only when the input ends with `\n`, it has a
/// `    message:` line and parses, and (cut tail rule) its leaf paths equal those of the last
/// message record emitted before it and none of its block lists is shorter than the list at the
/// same path there (anything when there is none), and the last element of every list of messages
/// on its trailing path has the leaf paths of the element before it; otherwise
/// `CutTail { records_kept }` is reported.
/// A root string (`message: "Deserialization failed!"`) has no fields to compare: it takes no
/// part in the comparison, and as the last record it is kept when its line is complete (closing
/// quote and `\n`).
pub(crate) fn read_rdm_yaml(
    input: &mut dyn BufRead,
    sink: &mut dyn RecordSink,
    format: FormatId,
    type_line: TypeLine,
    dialect: Dialect,
) -> Result<ReadReport, FormatError> {
    let mut lines = Lines::new(input, dialect);
    let header = read_header(&mut lines, format, type_line)?;
    sink.header(header);

    let mut out = Emitter {
        sink,
        held: None,
        earlier_message: None,
        emitted: 0,
    };
    let mut warnings = Vec::new();
    let mut index: u64 = 0;
    while lines.fill()? {
        let line = lines.number();
        let parsed = match parse_record(&mut lines) {
            Ok(record) => Ok(record),
            Err(ParseError::Io(e)) => return Err(FormatError::Io(e)),
            Err(ParseError::Bad(reason)) => {
                resync(&mut lines, line)?;
                Err(reason)
            }
        };
        let followed = lines.fill()?;
        match parsed {
            Ok(record) if followed => out.complete(record),
            Err(reason) if followed => warnings.push(FormatWarning::BadRecord {
                index,
                line,
                reason,
            }),
            Ok(record)
                if lines.ended_with_newline()
                    && out.last_is_complete(&record.value, lines.took_flow_list()) =>
            {
                out.complete(record);
            }
            _ => {
                out.flush();
                warnings.push(FormatWarning::CutTail {
                    records_kept: out.emitted,
                });
            }
        }
        index += 1;
    }
    out.flush();
    Ok(ReadReport {
        records: out.emitted,
        warnings,
    })
}

/// Hands records to the sink one record late, so the last one can still be compared with the
/// record before it.
struct Emitter<'s> {
    sink: &'s mut dyn RecordSink,
    /// The latest complete record, not emitted yet.
    held: Option<RawRecord>,
    /// Skeleton of the last emitted message (`Map`) record, saved when a non `Map` record came
    /// after it; `held` is newer when it is a `Map`.
    earlier_message: Option<Skeleton>,
    emitted: u64,
}

impl Emitter<'_> {
    fn complete(&mut self, record: RawRecord) {
        let record_is_message = matches!(record.value, Value::Map(_));
        if let Some(previous) = self.held.replace(record) {
            if matches!(previous.value, Value::Map(_)) && !record_is_message {
                self.earlier_message = Some(Skeleton::of(&previous.value));
            }
            self.sink.record(previous);
            self.emitted += 1;
        }
    }

    fn flush(&mut self) {
        if let Some(previous) = self.held.take() {
            self.sink.record(previous);
            self.emitted += 1;
        }
    }

    /// The cut tail check of a last record against the last message record before it (none in
    /// a single record file): the same leaf paths, no block list shorter than the list at the
    /// same path there, and a whole trailing path (`trailing_path_whole`).
    ///
    /// `flow_lists`: the file has flow lists. The recorder writes every list of primitives of a
    /// file the same way (block lists before v3, flow lists from v3 on), so a list of primitives
    /// is then a flow list. A cut inside a flow list is caught by its missing `]` and newline,
    /// so flow lists are not compared.
    fn last_is_complete(&self, last: &Value, flow_lists: bool) -> bool {
        if matches!(last, Value::Text(_)) {
            // `parse_scalar` only accepts a string with its closing quote.
            return true;
        }
        let last = Skeleton::of(last);
        let held;
        let previous = match &self.held {
            Some(RawRecord {
                value: value @ Value::Map(_),
                ..
            }) => {
                held = Skeleton::of(value);
                Some(&held)
            }
            _ => self.earlier_message.as_ref(),
        };
        let compared = |a: bool, b: bool| !(flow_lists && (a || b));
        if !trailing_path_whole(&last, previous, compared) {
            return false;
        }
        previous.is_none_or(|previous| {
            let lengths = previous.lists();
            previous.leaves() == last.leaves()
                && last.lists().iter().all(|(path, &(n, primitive))| {
                    lengths.get(path).is_none_or(|&(p, previous_primitive)| {
                        !compared(primitive, previous_primitive) || n >= p
                    })
                })
        })
    }
}

/// What the cut tail rule needs of a record: its messages and lists without the values. A list
/// of primitives keeps only its length, so a large payload costs nothing here.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Skeleton {
    /// A scalar or a string.
    Leaf,
    /// `primitive`: a list of numbers or booleans, whose `items` are not kept.
    List {
        len: usize,
        primitive: bool,
        items: Vec<Skeleton>,
    },
    /// Fields in the order of the file.
    Map(Vec<(String, Skeleton)>),
}

impl Skeleton {
    fn of(value: &Value) -> Self {
        let primitive = |len: usize| Skeleton::List {
            len,
            primitive: true,
            items: Vec::new(),
        };
        match value {
            Value::Map(fields) => Skeleton::Map(
                fields
                    .iter()
                    .map(|(name, field)| (name.clone(), Skeleton::of(field)))
                    .collect(),
            ),
            Value::List(items) => Skeleton::List {
                len: items.len(),
                primitive: false,
                items: items.iter().map(Skeleton::of).collect(),
            },
            Value::NumList(v) => primitive(v.len()),
            Value::BoolList(v) => primitive(v.len()),
            Value::Bytes(v) => primitive(v.len()),
            _ => Skeleton::Leaf,
        }
    }

    /// Dotted paths through maps; everything else, including any list, is one leaf (a non map
    /// root is the leaf `""`).
    fn leaves(&self) -> BTreeSet<String> {
        fn walk(node: &Skeleton, path: &mut String, out: &mut BTreeSet<String>) {
            match node {
                Skeleton::Map(fields) => {
                    for (name, field) in fields {
                        let len = path.len();
                        if len > 0 {
                            path.push('.');
                        }
                        path.push_str(name);
                        walk(field, path, out);
                        path.truncate(len);
                    }
                }
                _ => {
                    out.insert(path.clone());
                }
            }
        }
        let mut out = BTreeSet::new();
        walk(self, &mut String::new(), &mut out);
        out
    }

    /// Element count of every list (nested ones too) by path, with `true` for a list of
    /// primitives: fields joined with `.`, list elements as `[i]` (`data[2].readings`); a list
    /// root is the path `""`.
    fn lists(&self) -> BTreeMap<String, (usize, bool)> {
        fn walk(node: &Skeleton, path: &mut String, out: &mut BTreeMap<String, (usize, bool)>) {
            match node {
                Skeleton::Leaf => {}
                Skeleton::Map(fields) => {
                    for (name, field) in fields {
                        let len = path.len();
                        if len > 0 {
                            path.push('.');
                        }
                        path.push_str(name);
                        walk(field, path, out);
                        path.truncate(len);
                    }
                }
                Skeleton::List {
                    len,
                    primitive,
                    items,
                } => {
                    for (i, item) in items.iter().enumerate() {
                        let at = path.len();
                        let _ = write!(path, "[{i}]");
                        walk(item, path, out);
                        path.truncate(at);
                    }
                    out.insert(path.clone(), (*len, *primitive));
                }
            }
        }
        let mut out = BTreeMap::new();
        walk(self, &mut String::new(), &mut out);
        out
    }
}

/// Follows the trailing path of the last record (its last field in file order, down through
/// messages and the last element of lists), where a cut lands; whatever is followed by more
/// text is whole. Alongside it walks a reference node of the same type: the same field of the
/// reference message, and for a list element the element at the same index in the previous
/// record, else the element before it in the same list, else the last element of the
/// reference list. On the way:
/// - a list shorter than its reference list fails (`compared` excludes flow lists), so the
///   trailing list of an element the previous record lacks is compared with a sibling;
/// - the last element of a list of messages must have the leaf paths of the element before it,
///   else of an element of the same list in the previous record.
///
/// With no previous record only the elements of the same list are references.
fn trailing_path_whole(
    last: &Skeleton,
    previous: Option<&Skeleton>,
    compared: impl Fn(bool, bool) -> bool,
) -> bool {
    let mut current = last;
    let mut reference = previous;
    loop {
        match current {
            Skeleton::Leaf => return true,
            Skeleton::Map(fields) => {
                let Some((name, field)) = fields.last() else {
                    return true;
                };
                reference = match reference {
                    Some(Skeleton::Map(fields)) => {
                        fields.iter().find(|(n, _)| n == name).map(|(_, f)| f)
                    }
                    _ => None,
                };
                current = field;
            }
            Skeleton::List {
                len,
                primitive,
                items,
            } => {
                let reference_items: &[Skeleton] = match reference {
                    Some(Skeleton::List {
                        len: reference_len,
                        primitive: reference_primitive,
                        items,
                    }) => {
                        if compared(*primitive, *reference_primitive) && len < reference_len {
                            return false;
                        }
                        items
                    }
                    _ => &[],
                };
                let Some((last_item, earlier)) = items.split_last() else {
                    return true;
                };
                let before = earlier.last();
                if let Skeleton::Map(_) = last_item {
                    let peer = before
                        .or(reference_items.last())
                        .filter(|peer| matches!(peer, Skeleton::Map(_)));
                    if peer.is_some_and(|peer| peer.leaves() != last_item.leaves()) {
                        return false;
                    }
                }
                reference = reference_items
                    .get(earlier.len())
                    .or(before)
                    .or(reference_items.last());
                current = last_item;
            }
        }
    }
}

/// Dotted paths through `Map` values; every non `Map` value, including any list, is one leaf
/// (a non `Map` root is the leaf `""`).
pub(crate) fn record_leaf_set(value: &Value) -> BTreeSet<String> {
    Skeleton::of(value).leaves()
}

/// `data:`, `  start_timestamp: <i64>`, `  type: <std::quoted>` when present,
/// `  format_version: 4` (v4 only), `  messages:`.
fn read_header(
    lines: &mut Lines<'_>,
    format: FormatId,
    type_line: TypeLine,
) -> Result<FileHeader, FormatError> {
    if !lines.fill()? {
        return Err(corrupt("empty file"));
    }
    header_line(lines, |text| (text == b"data:").then_some(()))?;
    let start_ns = header_line(lines, |text| {
        let digits = text.strip_prefix(b"  start_timestamp: ")?;
        std::str::from_utf8(digits).ok()?.parse::<i64>().ok()
    })?;
    let type_name = match type_line {
        TypeLine::Absent => None,
        TypeLine::Present => Some(header_line(lines, |text| {
            unquote(text.strip_prefix(b"  type: ")?)
        })?),
    };
    if lines.dialect() == Dialect::V4 {
        header_line(lines, |text| (text == FORMAT_VERSION_LINE).then_some(()))?;
    }
    header_line(lines, |text| (text == b"  messages:").then_some(()))?;
    Ok(FileHeader {
        start_ns,
        type_name,
        format,
    })
}

/// One complete header line through `check`; anything else is a cut header.
fn header_line<T>(
    lines: &mut Lines<'_>,
    check: impl FnOnce(&[u8]) -> Option<T>,
) -> Result<T, FormatError> {
    if !lines.fill()? || lines.ending() != Ending::Newline {
        return Err(corrupt("header cut"));
    }
    let value = check(lines.text()).ok_or_else(|| corrupt("header cut"))?;
    lines.advance()?;
    Ok(value)
}

/// The text of `std::quoted`: `"` around, `\"` and `\\` unescaped.
fn unquote(text: &[u8]) -> Option<String> {
    let inner = text.strip_prefix(b"\"")?;
    let mut out = Vec::with_capacity(inner.len());
    let mut bytes = inner.iter();
    while let Some(&b) = bytes.next() {
        match b {
            b'\\' => out.push(*bytes.next()?),
            b'"' => {
                return bytes
                    .next()
                    .is_none()
                    .then(|| String::from_utf8_lossy(&out).into_owned());
            }
            _ => out.push(b),
        }
    }
    None
}

fn corrupt(reason: &str) -> FormatError {
    FormatError::Corrupt {
        entry: String::new(),
        reason: reason.to_string(),
    }
}

/// A line where a record starts: `  - timestamp: `, or the last line of a cut input (no `\n`)
/// that is the start of one from `  -` on (`  - ti`), so the record before it counts as
/// complete. One or two spaces could also start a further line of the record before, so they
/// are no boundary.
fn is_record_boundary(lines: &Lines<'_>) -> bool {
    let text = lines.text();
    text.starts_with(RECORD_START)
        || (lines.ending() == Ending::Eof && text.len() >= 3 && RECORD_START.starts_with(text))
}

/// One record from its start line through its value; the next line must be a record boundary
/// or the end of the input.
fn parse_record(lines: &mut Lines<'_>) -> Result<RawRecord, ParseError> {
    let Some(digits) = lines.text().strip_prefix(RECORD_START) else {
        return Err(ParseError::bad("expected a record"));
    };
    let recv_ns = std::str::from_utf8(digits)
        .ok()
        .and_then(|s| s.parse::<i64>().ok())
        .ok_or_else(|| ParseError::bad("bad timestamp"))?;
    if lines.ending() == Ending::Eof {
        return Err(ParseError::bad("timestamp line cut"));
    }
    lines.advance()?;
    if !lines.fill()? {
        return Err(ParseError::bad("message line missing"));
    }
    let Some(rest) = lines.text().strip_prefix(MESSAGE_LINE) else {
        return Err(ParseError::bad("message line missing"));
    };
    let value = if lines.ending() == Ending::Flow {
        lines.take_flow()?
    } else {
        let rest = rest.to_vec();
        lines.advance()?;
        parse_value(lines, 4, &rest)?
    };
    if lines.fill()? && !is_record_boundary(lines) {
        return Err(ParseError::bad("unexpected line"));
    }
    Ok(RawRecord { recv_ns, value })
}

/// Skips lines up to the next record boundary or the end of the input; the record's own start
/// line (still loaded when it was the bad part) is always skipped.
fn resync(lines: &mut Lines<'_>, start_line: u64) -> Result<(), FormatError> {
    if lines.fill()? && lines.number() == start_line {
        lines.advance()?;
    }
    while lines.fill()? && !is_record_boundary(lines) {
        lines.advance()?;
    }
    Ok(())
}
