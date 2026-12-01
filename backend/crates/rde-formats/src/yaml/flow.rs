//! Flow lists of primitive arrays (format v3): `key: [a, b, ...]` on one line. Read straight from
//! the input buffer, element by element, so the line text is never built.

use std::io::BufRead;

use super::lines::{fill_buf, skip_line};
use super::scalar::parse_scalar;
use super::{Dialect, ParseError};
use crate::types::Value;

/// Longest element text accepted (`-9223372036854775808`, `18446744073709551615` and six
/// decimal floats up to about 1e300 fit).
const MAX_ELEMENT: usize = 400;

/// Parses a flow list from just after its `[` through `]\n` (or `]\r\n`). Elements are separated
/// by `, `; all integers 0..=255 -> `Bytes`, other numbers -> `NumList`, any `0x` element ->
/// `NumList` of code points, `true`/`false` -> `BoolList`, `[]` -> `NumList(vec![])`.
/// On an error the input is consumed through the end of the line (or the end of the input).
pub(crate) fn parse_flow_list(input: &mut dyn BufRead, dialect: Dialect) -> Result<Value, String> {
    parse_flow(input, dialect).map_err(|e| e.to_string())
}

/// `parse_flow_list` that keeps an input error apart from a grammar error.
pub(super) fn parse_flow(input: &mut dyn BufRead, dialect: Dialect) -> Result<Value, ParseError> {
    let mut acc = Acc::Empty;
    let mut element: Vec<u8> = Vec::with_capacity(32);
    let mut closed = false;
    let mut carriage_return = false;
    loop {
        let avail = fill_buf(input)?;
        if avail.is_empty() {
            return Err(ParseError::bad("flow list cut"));
        }
        let mut outcome: Option<Result<(), String>> = None;
        let mut used = 0;
        for &b in avail {
            used += 1;
            if closed {
                match b {
                    b'\n' => outcome = Some(Ok(())),
                    b'\r' if !carriage_return => {
                        carriage_return = true;
                        continue;
                    }
                    _ => outcome = Some(Err("text after a flow list".to_string())),
                }
                break;
            }
            match b {
                b',' => {
                    if let Err(e) = acc.push(&element, dialect) {
                        outcome = Some(Err(e));
                        break;
                    }
                    element.clear();
                }
                b' ' if element.is_empty() => {}
                b']' => {
                    // `[]` is the only list whose `]` closes no element.
                    let empty_list = element.is_empty() && matches!(acc, Acc::Empty);
                    if !empty_list && let Err(e) = acc.push(&element, dialect) {
                        outcome = Some(Err(e));
                        break;
                    }
                    element.clear();
                    closed = true;
                }
                b'\n' => {
                    outcome = Some(Err("line ended inside a flow list".to_string()));
                    break;
                }
                _ if element.len() >= MAX_ELEMENT => {
                    outcome = Some(Err("flow list element too long".to_string()));
                    break;
                }
                _ => element.push(b),
            }
        }
        let newline_taken = used > 0 && avail[used - 1] == b'\n';
        input.consume(used);
        match outcome {
            None => {}
            Some(Ok(())) => return Ok(acc.finish()),
            Some(Err(reason)) => {
                if !newline_taken {
                    skip_line(input)?;
                }
                return Err(ParseError::Bad(reason));
            }
        }
    }
}

/// The elements so far, in the narrowest list kind that holds them all.
enum Acc {
    Empty,
    Bytes(Vec<u8>),
    Nums(Vec<f64>),
    Bools(Vec<bool>),
}

impl Acc {
    fn push(&mut self, element: &[u8], dialect: Dialect) -> Result<(), String> {
        if element.is_empty() {
            return Err("empty element in a flow list".to_string());
        }
        // Fast path for payload bytes: up to three digits.
        if element.len() <= 3 && element.iter().all(u8::is_ascii_digit) {
            let n = element
                .iter()
                .fold(0u16, |n, &d| n * 10 + u16::from(d - b'0'));
            return match u8::try_from(n) {
                Ok(byte) => self.push_byte(byte),
                Err(_) => self.push_num(f64::from(n)),
            };
        }
        match parse_scalar(element, dialect)? {
            Value::Int(i) => match u8::try_from(i) {
                Ok(byte) => self.push_byte(byte),
                Err(_) => self.push_num(i as f64),
            },
            Value::UInt(u) => match u8::try_from(u) {
                Ok(byte) => self.push_byte(byte),
                Err(_) => self.push_num(u as f64),
            },
            Value::Float(f) => self.push_num(f),
            Value::Char(c) => self.push_num(f64::from(c)),
            Value::Bool(b) => match self {
                Acc::Empty => {
                    *self = Acc::Bools(vec![b]);
                    Ok(())
                }
                Acc::Bools(v) => {
                    v.push(b);
                    Ok(())
                }
                _ => Err(mixed()),
            },
            _ => Err(format!(
                "not a flow list element: {:?}",
                String::from_utf8_lossy(element)
            )),
        }
    }

    fn push_byte(&mut self, byte: u8) -> Result<(), String> {
        match self {
            Acc::Empty => *self = Acc::Bytes(vec![byte]),
            Acc::Bytes(v) => v.push(byte),
            Acc::Nums(v) => v.push(f64::from(byte)),
            Acc::Bools(_) => return Err(mixed()),
        }
        Ok(())
    }

    /// A number that is not a byte (a `0x` element included): the list is a `NumList` from now on.
    fn push_num(&mut self, n: f64) -> Result<(), String> {
        match self {
            Acc::Empty => *self = Acc::Nums(vec![n]),
            Acc::Bytes(v) => {
                let mut nums: Vec<f64> = v.iter().map(|&b| f64::from(b)).collect();
                nums.push(n);
                *self = Acc::Nums(nums);
            }
            Acc::Nums(v) => v.push(n),
            Acc::Bools(_) => return Err(mixed()),
        }
        Ok(())
    }

    fn finish(self) -> Value {
        match self {
            Acc::Empty => Value::NumList(Vec::new()),
            Acc::Bytes(v) => Value::Bytes(v),
            Acc::Nums(v) => Value::NumList(v),
            Acc::Bools(v) => Value::BoolList(v),
        }
    }
}

fn mixed() -> String {
    "flow list mixes booleans and numbers".to_string()
}
