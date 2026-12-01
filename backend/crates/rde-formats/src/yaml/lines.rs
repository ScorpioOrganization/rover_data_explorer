//! Line reader over a `BufRead`: one line at a time, `\n` and a trailing `\r` removed, the
//! number of each line counted. A key line that opens a flow list (`<indent>key: [`) is cut
//! after the `[` and the list stays in the input, so a 200 MB voxel line is never copied:
//! the caller either parses it (`take_flow`), appends it (`complete`) or skips it (`advance`).

use std::io::{self, BufRead};

use super::flow::parse_flow;
use super::{Dialect, ParseError};
use crate::types::Value;

/// How many bytes of a line are searched for `: [` before the rest is read as plain text.
const FLOW_PROBE_LIMIT: usize = 4096;

/// How the loaded line ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Ending {
    Newline,
    /// End of input without `\n`.
    Eof,
    /// A flow list starts: the text ends with `[`, the rest of the line is still in the input.
    Flow,
}

pub(crate) struct Lines<'a> {
    input: &'a mut dyn BufRead,
    text: Vec<u8>,
    ending: Ending,
    /// `text` holds a line that was not taken yet.
    loaded: bool,
    /// 1 based number of the loaded line (of the last loaded line once it is taken).
    number: u64,
    /// The last byte taken from the input was `\n`.
    ended_with_newline: bool,
    /// A flow list was parsed (`take_flow`) since the start of the input.
    took_flow_list: bool,
    dialect: Dialect,
}

impl<'a> Lines<'a> {
    pub(crate) fn new(input: &'a mut dyn BufRead, dialect: Dialect) -> Self {
        Lines {
            input,
            text: Vec::new(),
            ending: Ending::Eof,
            loaded: false,
            number: 0,
            ended_with_newline: false,
            took_flow_list: false,
            dialect,
        }
    }

    /// How the values of this input are written.
    pub(crate) fn dialect(&self) -> Dialect {
        self.dialect
    }

    /// Loads the next line unless one is loaded; `false` at the end of the input.
    pub(crate) fn fill(&mut self) -> io::Result<bool> {
        if self.loaded {
            return Ok(true);
        }
        self.text.clear();
        let mut probing = true;
        let mut got_any = false;
        loop {
            let avail = fill_buf(self.input)?;
            if avail.is_empty() {
                if !got_any {
                    return Ok(false);
                }
                self.ending = Ending::Eof;
                break;
            }
            got_any = true;
            let (take, newline) = match memchr::memchr(b'\n', avail) {
                Some(i) => (i, true),
                None => (avail.len(), false),
            };
            let mut rest_from = 0;
            if probing {
                let old = self.text.len();
                let probe = take.min(FLOW_PROBE_LIMIT - old);
                self.text.extend_from_slice(&avail[..probe]);
                if let Some(end) = flow_start(&self.text) {
                    // The `[` was not in the text checked before, so it is in this chunk.
                    debug_assert!(end > old);
                    self.text.truncate(end);
                    self.input.consume(end - old);
                    self.ending = Ending::Flow;
                    break;
                }
                probing = self.text.len() < FLOW_PROBE_LIMIT;
                rest_from = probe;
            }
            self.text.extend_from_slice(&avail[rest_from..take]);
            self.input.consume(take + usize::from(newline));
            if newline {
                self.ending = Ending::Newline;
                break;
            }
        }
        if self.ending != Ending::Flow && self.text.last() == Some(&b'\r') {
            self.text.pop();
        }
        self.ended_with_newline = self.ending == Ending::Newline;
        self.number += 1;
        self.loaded = true;
        Ok(true)
    }

    /// The loaded line, without its line end.
    pub(crate) fn text(&self) -> &[u8] {
        &self.text
    }

    pub(crate) fn ending(&self) -> Ending {
        self.ending
    }

    /// 1 based number of the loaded line.
    pub(crate) fn number(&self) -> u64 {
        self.number
    }

    /// The text taken so far ends with `\n` (meaningful once the input is exhausted).
    pub(crate) fn ended_with_newline(&self) -> bool {
        self.ended_with_newline
    }

    /// A flow list was parsed since the start of the input.
    pub(crate) fn took_flow_list(&self) -> bool {
        self.took_flow_list
    }

    /// Takes the loaded line; the rest of a flow line is skipped without copying it.
    pub(crate) fn advance(&mut self) -> io::Result<()> {
        if self.loaded && self.ending == Ending::Flow {
            self.ended_with_newline = skip_line(self.input)?;
        }
        self.loaded = false;
        Ok(())
    }

    /// Parses the flow list of the loaded `Flow` line and takes the line.
    pub(crate) fn take_flow(&mut self) -> Result<Value, ParseError> {
        debug_assert!(self.loaded && self.ending == Ending::Flow);
        self.loaded = false;
        let result = parse_flow(self.input, self.dialect);
        // On success the list ended with `]\n`; on an error the record is not kept anyway.
        self.ended_with_newline = result.is_ok();
        self.took_flow_list |= result.is_ok();
        result
    }

    /// Reads the rest of a `Flow` line into the text, so it can be used as plain text.
    pub(crate) fn complete(&mut self) -> io::Result<()> {
        if !self.loaded || self.ending != Ending::Flow {
            return Ok(());
        }
        let n = self.input.read_until(b'\n', &mut self.text)?;
        self.ending = if n > 0 && self.text.last() == Some(&b'\n') {
            self.text.pop();
            if self.text.last() == Some(&b'\r') {
                self.text.pop();
            }
            Ending::Newline
        } else {
            Ending::Eof
        };
        self.ended_with_newline = self.ending == Ending::Newline;
        Ok(())
    }
}

/// `fill_buf`, retried when interrupted.
pub(super) fn fill_buf(input: &mut dyn BufRead) -> io::Result<&[u8]> {
    loop {
        match input.fill_buf() {
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            // Re-borrow so the loop does not hold the borrow of a failed attempt.
            Ok(_) => return input.fill_buf(),
            Err(e) => return Err(e),
        }
    }
}

/// Consumes the input through the next `\n` without copying; `true` when a `\n` was found.
pub(super) fn skip_line(input: &mut dyn BufRead) -> io::Result<bool> {
    loop {
        let avail = fill_buf(input)?;
        if avail.is_empty() {
            return Ok(false);
        }
        match memchr::memchr(b'\n', avail) {
            Some(i) => {
                input.consume(i + 1);
                return Ok(true);
            }
            None => {
                let n = avail.len();
                input.consume(n);
            }
        }
    }
}

/// End of `<spaces><key>: [` at the start of a line (the index after `[`). The key is
/// `[A-Za-z0-9_]+`, so the result depends only on the bytes up to the `[` and a string value
/// (quoted) or a list item (`- ...`) never matches.
fn flow_start(line: &[u8]) -> Option<usize> {
    let indent = line.iter().take_while(|&&b| b == b' ').count();
    let rest = &line[indent..];
    let colon = rest.iter().position(|&b| b == b':')?;
    let key = &rest[..colon];
    if key.is_empty() || !key.iter().all(|&b| b.is_ascii_alphanumeric() || b == b'_') {
        return None;
    }
    (rest.get(colon + 1..colon + 3) == Some(b" [")).then_some(indent + colon + 3)
}
