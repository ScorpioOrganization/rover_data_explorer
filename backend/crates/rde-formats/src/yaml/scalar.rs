//! One value on a key or list item line (docs/data-formats.md, value encoding table).

use super::Dialect;
use crate::types::Value;

/// The text after `key: ` or `- `.
///
/// `Legacy` (v1 to v3):
/// - `"` ... last `"` -> `Text`, no unescaping (quirk 2), invalid UTF-8 replaced;
/// - `true`, `false` -> `Bool`;
/// - `0x<hex>` -> `Char`;
/// - an integer without `.` -> `Int` when it fits `i64`, else `UInt`;
/// - a number with `.`, `nan`, `-nan`, `inf`, `-inf` -> `Float`.
///
/// `V4` differs in two places:
/// - a string is unescaped (`\"` `\\` `\n` `\r` `\t` `\0` `\xNN` `\N` `\L` `\P`, nothing else) and
///   its closing quote is the first unescaped one, which must end the text;
/// - a number with `.` or an exponent -> `Float`, `.nan`, `.inf` and `-.inf` -> `Float`; the
///   spellings `nan` and `inf` are not v4 values.
pub(crate) fn parse_scalar(text: &[u8], dialect: Dialect) -> Result<Value, String> {
    if text.first() == Some(&b'"') {
        return match dialect {
            Dialect::Legacy => match text {
                [b'"', inner @ .., b'"'] => {
                    Ok(Value::Text(String::from_utf8_lossy(inner).into_owned()))
                }
                _ => Err("string without closing quote".to_string()),
            },
            Dialect::V4 => unescape(&text[1..]).map(Value::Text),
        };
    }
    match text {
        b"true" => return Ok(Value::Bool(true)),
        b"false" => return Ok(Value::Bool(false)),
        _ => {}
    }
    match (dialect, text) {
        (Dialect::Legacy, b"nan") => return Ok(Value::Float(f64::NAN)),
        (Dialect::Legacy, b"-nan") => return Ok(Value::Float(-f64::NAN)),
        (Dialect::Legacy, b"inf") => return Ok(Value::Float(f64::INFINITY)),
        (Dialect::Legacy, b"-inf") => return Ok(Value::Float(f64::NEG_INFINITY)),
        (Dialect::V4, b".nan") => return Ok(Value::Float(f64::NAN)),
        (Dialect::V4, b".inf") => return Ok(Value::Float(f64::INFINITY)),
        (Dialect::V4, b"-.inf") => return Ok(Value::Float(f64::NEG_INFINITY)),
        _ => {}
    }
    let bad = || format!("not a value: {:?}", String::from_utf8_lossy(text));
    let s = std::str::from_utf8(text).map_err(|_| bad())?;
    if let Some(hex) = s.strip_prefix("0x") {
        return u32::from_str_radix(hex, 16)
            .map(Value::Char)
            .map_err(|_| bad());
    }
    let numeric = !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'-' | b'+' | b'.' | b'e' | b'E'));
    if !numeric {
        return Err(bad());
    }
    let is_float = match dialect {
        Dialect::Legacy => s.contains('.'),
        Dialect::V4 => s.contains(['.', 'e', 'E']),
    };
    if is_float {
        return s.parse::<f64>().map(Value::Float).map_err(|_| bad());
    }
    if let Ok(i) = s.parse::<i64>() {
        return Ok(Value::Int(i));
    }
    s.parse::<u64>().map(Value::UInt).map_err(|_| bad())
}

/// The text of a v4 string after its opening quote: through the first unescaped `"`, which must
/// be the last byte. Raw bytes are taken as UTF-8 (an invalid sequence becomes U+FFFD); an escape
/// the writer never writes is an error.
fn unescape(inner: &[u8]) -> Result<String, String> {
    let mut out: Vec<u8> = Vec::with_capacity(inner.len());
    let mut i = 0;
    let mut char_buf = [0u8; 4];
    while let Some(&b) = inner.get(i) {
        i += 1;
        match b {
            b'"' => {
                return if i == inner.len() {
                    Ok(String::from_utf8_lossy(&out).into_owned())
                } else {
                    Err("text after the closing quote of a string".to_string())
                };
            }
            b'\\' => {
                let Some(&escape) = inner.get(i) else {
                    return Err("string without closing quote".to_string());
                };
                i += 1;
                let decoded: char = match escape {
                    b'"' => '"',
                    b'\\' => '\\',
                    b'n' => '\n',
                    b'r' => '\r',
                    b't' => '\t',
                    b'0' => '\0',
                    b'N' => '\u{85}',
                    b'L' => '\u{2028}',
                    b'P' => '\u{2029}',
                    b'x' => {
                        // The writer writes `\xNN` for the C0 controls and DEL only.
                        let code = inner
                            .get(i..i + 2)
                            .and_then(|hex| std::str::from_utf8(hex).ok())
                            .filter(|hex| hex.bytes().all(|c| c.is_ascii_hexdigit()))
                            .and_then(|hex| u8::from_str_radix(hex, 16).ok())
                            .filter(u8::is_ascii)
                            .ok_or_else(|| "bad escape in a string: \\x".to_string())?;
                        i += 2;
                        char::from(code)
                    }
                    other => {
                        return Err(format!(
                            "bad escape in a string: \\{}",
                            other.escape_ascii()
                        ));
                    }
                };
                out.extend_from_slice(decoded.encode_utf8(&mut char_buf).as_bytes());
            }
            _ => out.push(b),
        }
    }
    Err("string without closing quote".to_string())
}
