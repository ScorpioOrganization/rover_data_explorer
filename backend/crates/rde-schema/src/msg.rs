//! Parser of ROS 2 `.msg` text.

use crate::{ArrayKind, FieldKind, MsgConstant, MsgField, MsgType, PrimType, SchemaError};

/// Parses the text of one `.msg` file.
///
/// `full_name` is `"pkg/Name"` (unqualified field types resolve in `pkg`), `file` is only used in
/// error messages. Supported: primitives, `string<=N`, `T[N]`, `T[<=N]`, `T[]`, `pkg/Name`,
/// `pkg/msg/Name`, `Header` (is `std_msgs/Header`), constants, default values (skipped) and
/// comments.
pub fn parse_msg(full_name: &str, text: &str, file: &str) -> Result<MsgType, SchemaError> {
    let pkg = full_name.split_once('/').map_or("", |(p, _)| p);
    let mut fields = Vec::new();
    let mut constants = Vec::new();
    for (i, raw) in text.lines().enumerate() {
        let line_no = u32::try_from(i + 1).unwrap_or(u32::MAX);
        let fail = |reason: &str| SchemaError::Parse {
            file: file.to_string(),
            line: line_no,
            reason: reason.to_string(),
        };
        let line = strip_comment(raw).trim();
        if line.is_empty() {
            continue;
        }
        let (type_token, rest) = match line.split_once(char::is_whitespace) {
            Some((t, r)) => (t, r.trim_start()),
            None => return Err(fail("expected a type and a name")),
        };
        let (base, array) = parse_type(type_token, pkg).map_err(|r| fail(&r))?;
        if let Some((name, value)) = split_constant(rest) {
            let name = name.trim();
            check_name(name).map_err(|r| fail(&r))?;
            let FieldKind::Prim(prim) = base else {
                return Err(fail("a constant must have a primitive type"));
            };
            if array != ArrayKind::None {
                return Err(fail("a constant cannot be an array"));
            }
            let value = value.trim();
            if value.is_empty() {
                return Err(fail("a constant needs a value"));
            }
            constants.push(MsgConstant {
                name: name.to_string(),
                prim,
                value: value.to_string(),
            });
        } else {
            // `name` or `name default`; the default value is not needed.
            let name = rest.split_whitespace().next().unwrap_or("");
            check_name(name).map_err(|r| fail(&r))?;
            fields.push(MsgField {
                name: name.to_string(),
                kind: base,
                array,
            });
        }
    }
    Ok(MsgType {
        full_name: full_name.to_string(),
        fields,
        constants,
    })
}

/// The line without its `#` comment; a `#` inside quotes belongs to a string value.
fn strip_comment(line: &str) -> &str {
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for (i, c) in line.char_indices() {
        match quote {
            Some(q) => {
                if escaped {
                    escaped = false;
                } else if c == '\\' {
                    escaped = true;
                } else if c == q {
                    quote = None;
                }
            }
            None => match c {
                '"' | '\'' => quote = Some(c),
                '#' => return &line[..i],
                _ => {}
            },
        }
    }
    line
}

/// `NAME = value` or `NAME=value`: the text after the type contains `=` before any quote.
fn split_constant(rest: &str) -> Option<(&str, &str)> {
    let eq = rest.find('=')?;
    if let Some(q) = rest.find(['"', '\''])
        && q < eq
    {
        return None;
    }
    Some((&rest[..eq], &rest[eq + 1..]))
}

fn check_name(name: &str) -> Result<(), String> {
    let mut chars = name.chars();
    let ok = chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_');
    if ok {
        Ok(())
    } else if name.is_empty() {
        Err("missing name".to_string())
    } else {
        Err(format!("invalid name `{name}`"))
    }
}

fn prim_of(s: &str) -> Option<PrimType> {
    Some(match s {
        "bool" => PrimType::Bool,
        "byte" => PrimType::Byte,
        "char" => PrimType::Char,
        "int8" => PrimType::I8,
        "uint8" => PrimType::U8,
        "int16" => PrimType::I16,
        "uint16" => PrimType::U16,
        "int32" => PrimType::I32,
        "uint32" => PrimType::U32,
        "int64" => PrimType::I64,
        "uint64" => PrimType::U64,
        "float32" => PrimType::F32,
        "float64" => PrimType::F64,
        "string" => PrimType::String,
        "wstring" => PrimType::WString,
        _ => return None,
    })
}

/// Splits `T`, `T[N]`, `T[<=N]`, `T[]`; `string<=N` is a string.
fn parse_type(token: &str, pkg: &str) -> Result<(FieldKind, ArrayKind), String> {
    let (base, array) = match token.find('[') {
        None => (token, ArrayKind::None),
        Some(open) => {
            let inner = token[open + 1..]
                .strip_suffix(']')
                .ok_or_else(|| format!("unterminated array in `{token}`"))?;
            let array = if inner.is_empty() {
                ArrayKind::Unbounded
            } else if let Some(n) = inner.strip_prefix("<=") {
                ArrayKind::Bounded(parse_size(n, token)?)
            } else {
                ArrayKind::Fixed(parse_size(inner, token)?)
            };
            (&token[..open], array)
        }
    };
    // string<=N and wstring<=N: the bound is validated, not kept
    let base = match base.split_once("<=") {
        Some((b, n)) if b == "string" || b == "wstring" => {
            parse_size(n, token)?;
            b
        }
        _ => base,
    };
    if let Some(p) = prim_of(base) {
        return Ok((FieldKind::Prim(p), array));
    }
    Ok((FieldKind::Msg(message_name(base, pkg)?), array))
}

fn parse_size(n: &str, token: &str) -> Result<usize, String> {
    n.parse::<usize>()
        .map_err(|_| format!("invalid size `{n}` in `{token}`"))
}

/// `Header` -> `std_msgs/Header`, `Name` -> `<pkg>/Name`, `a/msg/Name` -> `a/Name`.
fn message_name(base: &str, pkg: &str) -> Result<String, String> {
    let parts: Vec<&str> = base.split('/').collect();
    let ok = parts
        .iter()
        .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
    if !ok {
        return Err(format!("invalid type `{base}`"));
    }
    match parts.as_slice() {
        ["Header"] => Ok("std_msgs/Header".to_string()),
        [name] => Ok(format!("{pkg}/{name}")),
        [p, name] | [p, "msg", name] => Ok(format!("{p}/{name}")),
        _ => Err(format!("invalid type `{base}`")),
    }
}
