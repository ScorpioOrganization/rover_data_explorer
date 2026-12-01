//! Block forms inside a record: maps (`key: ...` lines), block lists (`- ...` lines) and block
//! strings (`|`). A nested value never takes a line indented less than its own children, so a
//! record start (`  - timestamp: `, indent 2) always ends every open block.

use super::ParseError;
use super::lines::{Ending, Lines};
use super::scalar::parse_scalar;
use crate::types::Value;

/// Number of leading spaces.
fn indent_of(line: &[u8]) -> usize {
    line.iter().take_while(|&&b| b == b' ').count()
}

/// The value after `key:` on a line at indent `n`, the key line already taken; `rest` is the
/// text after the colon (a flow list is handled by the caller):
/// `""` -> children at `n + 2` (a list, a map, or an empty `List`); `" |"` -> block string with
/// lines at `n + 4`; `" <scalar>"` -> scalar.
pub(super) fn parse_value(
    lines: &mut Lines<'_>,
    n: usize,
    rest: &[u8],
) -> Result<Value, ParseError> {
    match rest {
        b"" => parse_children(lines, n + 2),
        b" |" => block_string(lines, n + 4),
        [b' ', scalar @ ..] => parse_scalar(scalar, lines.dialect()).map_err(ParseError::Bad),
        _ => Err(ParseError::bad("expected a space after ':'")),
    }
}

/// Children of an empty `key:`: a list or a map at indent `c` when the next line is there,
/// otherwise an empty list (an empty array of strings or messages).
fn parse_children(lines: &mut Lines<'_>, c: usize) -> Result<Value, ParseError> {
    if !lines.fill()? {
        return Ok(Value::List(Vec::new()));
    }
    let text = lines.text();
    if indent_of(text) != c || text.len() == c {
        return Ok(Value::List(Vec::new()));
    }
    if text[c] == b'-' {
        parse_list(lines, c)
    } else {
        parse_map(lines, c).map(Value::Map)
    }
}

/// `key: ...` lines at indent `k`, until a line with a smaller indent or the end of the input.
fn parse_map(lines: &mut Lines<'_>, k: usize) -> Result<Vec<(String, Value)>, ParseError> {
    let mut fields = Vec::new();
    while lines.fill()? {
        let text = lines.text();
        let indent = indent_of(text);
        if indent < k {
            break;
        }
        if indent > k {
            return Err(ParseError::bad("unexpected indentation"));
        }
        let line = &text[k..];
        let Some(colon) = line.iter().position(|&b| b == b':') else {
            return Err(ParseError::bad("expected a key"));
        };
        let key = &line[..colon];
        if key.is_empty() || !key.iter().all(|&b| b.is_ascii_alphanumeric() || b == b'_') {
            return Err(ParseError::bad("expected a key"));
        }
        // Keys are ASCII by the check above.
        let key = String::from_utf8_lossy(key).into_owned();
        let value = if lines.ending() == Ending::Flow {
            lines.take_flow()?
        } else {
            let rest = line[colon + 1..].to_vec();
            lines.advance()?;
            parse_value(lines, k, &rest)?
        };
        fields.push((key, value));
    }
    Ok(fields)
}

/// `- ...` lines at indent `m`. Items: bare `-` -> a message with fields at `m + 2`; `- |` ->
/// block string with lines at `m + 4`; `- <scalar>`. Only primitives -> `BoolList`, `Bytes` or
/// `NumList`; strings and messages -> `List`.
fn parse_list(lines: &mut Lines<'_>, m: usize) -> Result<Value, ParseError> {
    let mut items = Vec::new();
    while lines.fill()? {
        let text = lines.text();
        let indent = indent_of(text);
        if indent < m {
            break;
        }
        if indent > m || text.get(m) != Some(&b'-') {
            return Err(ParseError::bad("expected a list item"));
        }
        let rest = text[m + 1..].to_vec();
        lines.advance()?;
        let item = match rest.as_slice() {
            b"" => Value::Map(item_fields(lines, m + 2)?),
            b" |" => block_string(lines, m + 4)?,
            [b' ', scalar @ ..] => {
                parse_scalar(scalar, lines.dialect()).map_err(ParseError::Bad)?
            }
            _ => return Err(ParseError::bad("expected a space after '-'")),
        };
        items.push(item);
    }
    Ok(classify(items))
}

/// Fields of a message list item: a map at indent `f` when the next line is a key there.
fn item_fields(lines: &mut Lines<'_>, f: usize) -> Result<Vec<(String, Value)>, ParseError> {
    if !lines.fill()? {
        return Ok(Vec::new());
    }
    let text = lines.text();
    if indent_of(text) == f && text.get(f).is_some_and(|&b| b != b'-') {
        parse_map(lines, f)
    } else {
        Ok(Vec::new())
    }
}

/// A list of primitives as its compact kind; anything else stays a `List`.
fn classify(items: Vec<Value>) -> Value {
    if items.is_empty() {
        return Value::List(items);
    }
    if items.iter().all(|v| matches!(v, Value::Bool(_))) {
        return Value::BoolList(
            items
                .iter()
                .map(|v| matches!(v, Value::Bool(true)))
                .collect(),
        );
    }
    let numeric = items.iter().all(|v| {
        matches!(
            v,
            Value::Int(_) | Value::UInt(_) | Value::Float(_) | Value::Char(_)
        )
    });
    if !numeric {
        return Value::List(items);
    }
    let byte = |v: &Value| match v {
        Value::Int(i) => u8::try_from(*i).ok(),
        Value::UInt(u) => u8::try_from(*u).ok(),
        _ => None,
    };
    if let Some(bytes) = items.iter().map(byte).collect::<Option<Vec<u8>>>() {
        return Value::Bytes(bytes);
    }
    Value::NumList(
        items
            .iter()
            .map(|v| match v {
                Value::Int(i) => *i as f64,
                Value::UInt(u) => *u as f64,
                Value::Float(f) => *f,
                Value::Char(c) => f64::from(*c),
                _ => unreachable!("checked numeric above"),
            })
            .collect(),
    )
}

/// Lines with at least `c` leading spaces, from column `c`, joined with `\n`.
fn block_string(lines: &mut Lines<'_>, c: usize) -> Result<Value, ParseError> {
    let mut out: Vec<u8> = Vec::new();
    let mut first = true;
    while lines.fill()? {
        let text = lines.text();
        if text.len() < c || !text[..c].iter().all(|&b| b == b' ') {
            break;
        }
        // A content line shaped like `key: [` is text here; a line that ends the block keeps
        // its flow list for the map that owns it.
        lines.complete()?;
        let text = lines.text();
        if !first {
            out.push(b'\n');
        }
        out.extend_from_slice(&text[c..]);
        first = false;
        lines.advance()?;
    }
    Ok(Value::Text(String::from_utf8_lossy(&out).into_owned()))
}
