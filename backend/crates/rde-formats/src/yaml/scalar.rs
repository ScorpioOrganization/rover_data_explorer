//! One value on a key or list item line (docs/data-formats.md, value encoding table).

use crate::types::Value;

/// The text after `key: ` or `- `:
/// - `"` ... last `"` -> `Text`, no unescaping (quirk 2), invalid UTF-8 replaced;
/// - `true`, `false` -> `Bool`;
/// - `0x<hex>` -> `Char`;
/// - an integer without `.` -> `Int` when it fits `i64`, else `UInt`;
/// - a number with `.`, `nan`, `-nan`, `inf`, `-inf` -> `Float`.
pub(crate) fn parse_scalar(text: &[u8]) -> Result<Value, String> {
    if text.first() == Some(&b'"') {
        return match text {
            [b'"', inner @ .., b'"'] => {
                Ok(Value::Text(String::from_utf8_lossy(inner).into_owned()))
            }
            _ => Err("string without closing quote".to_string()),
        };
    }
    match text {
        b"true" => return Ok(Value::Bool(true)),
        b"false" => return Ok(Value::Bool(false)),
        b"nan" => return Ok(Value::Float(f64::NAN)),
        b"-nan" => return Ok(Value::Float(-f64::NAN)),
        b"inf" => return Ok(Value::Float(f64::INFINITY)),
        b"-inf" => return Ok(Value::Float(f64::NEG_INFINITY)),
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
    if s.contains('.') {
        return s.parse::<f64>().map(Value::Float).map_err(|_| bad());
    }
    if let Ok(i) = s.parse::<i64>() {
        return Ok(Value::Int(i));
    }
    s.parse::<u64>().map(Value::UInt).map_err(|_| bad())
}
