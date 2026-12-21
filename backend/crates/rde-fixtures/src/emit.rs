//! The record text: `Saver::print_header`, `Saver::save` and `Saver::yaml_saver` of
//! the recorder sources, with the v1 and v2
//! differences of the earlier revisions.

use std::fmt::Write as _;

use crate::val::{FormatVersion, UNSUPPORTED, Val, fmt_float, fmt_float_v4, fmt_float32_v4};

/// The header the recorder writes when it creates a file (and before every record of a
/// `last_message_only` entry). v1 has no `type:` line; v2 and v3 write the short type name
/// through `std::quoted`, `""` when `type_name` is `None`. v4 adds `  format_version: 4` after
/// the type line.
pub fn header(v: FormatVersion, start_ns: i64, type_name: Option<&str>) -> String {
    let mut out = String::from("data:\n");
    let _ = writeln!(out, "  start_timestamp: {start_ns}");
    if v != FormatVersion::V1 {
        let _ = writeln!(out, "  type: {}", quoted(type_name.unwrap_or("")));
    }
    if v == FormatVersion::V4 {
        out.push_str("  format_version: 4\n");
    }
    out.push_str("  messages:\n");
    out
}

/// One record: `  - timestamp: <recv_ns>`, then `    message:` and the value at indent 6.
pub fn record(v: FormatVersion, recv_ns: i64, message: &Val) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "  - timestamp: {recv_ns}");
    out.push_str("    message:");
    write_value(&mut out, v, message, 6);
    out
}

/// `std::quoted` with its defaults: `"` around, `"` and `\` escaped with `\`.
fn quoted(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        if c == '"' || c == '\\' {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// `yaml_saver`: what follows a key (or a `-`) whose line starts at `indent - 2`.
fn write_value(out: &mut String, v: FormatVersion, value: &Val, indent: usize) {
    match value {
        Val::Array(elements) => write_block_list(out, v, elements, indent),
        Val::Msg(fields) => {
            out.push('\n');
            for (name, field) in fields {
                push_indent(out, indent);
                out.push_str(name);
                out.push(':');
                write_value(out, v, field, indent + 2);
            }
        }
        Val::Str(text) => write_string(out, v, text, indent),
        Val::Unsupported => write_string(out, v, UNSUPPORTED, indent),
        Val::PrimArray(elements) => {
            if matches!(v, FormatVersion::V3 | FormatVersion::V4) {
                // PrimitiveArrayData: one flow list built by append_primitive_value.
                out.push_str(" [");
                for (i, element) in elements.iter().enumerate() {
                    if i > 0 {
                        out.push_str(", ");
                    }
                    out.push_str(&flow_element_text(v, element));
                }
                out.push_str("]\n");
            } else {
                // Before the third format every element was a PrimitiveData in a DataArray.
                for element in elements {
                    assert_primitive(element);
                }
                write_block_list(out, v, elements, indent);
            }
        }
        Val::Bool(_)
        | Val::Int(_)
        | Val::UInt(_)
        | Val::Float(_)
        | Val::Float32(_)
        | Val::Char(_) => {
            out.push(' ');
            out.push_str(&scalar_text(v, value));
            out.push('\n');
        }
    }
}

/// A `DataArray`: newline, then per element `-` at `indent` and the element at `indent + 2`.
fn write_block_list(out: &mut String, v: FormatVersion, elements: &[Val], indent: usize) {
    out.push('\n');
    for element in elements {
        push_indent(out, indent);
        out.push('-');
        write_value(out, v, element, indent + 2);
    }
}

/// `StringData`: quoted on the key line, or a `|` block whose lines (`std::getline`) sit at
/// `indent + 2`, so a trailing newline is lost and an empty line is only spaces.
fn write_string(out: &mut String, v: FormatVersion, text: &str, indent: usize) {
    if v == FormatVersion::V4 {
        out.push(' ');
        out.push_str(&escaped(text));
        out.push('\n');
    } else if text.contains('\n') {
        out.push_str(" |\n");
        let mut lines: Vec<&str> = text.split('\n').collect();
        if text.ends_with('\n') {
            lines.pop();
        }
        for line in lines {
            push_indent(out, indent + 2);
            out.push_str(line);
            out.push('\n');
        }
    } else {
        out.push_str(" \"");
        out.push_str(text);
        out.push_str("\"\n");
    }
}

/// A v4 string: always one line, YAML double quoted. `"` and `\` are escaped, `\n`, `\r`, `\t`
/// and NUL have short escapes, the other C0 controls and DEL are `\xNN`, U+0085, U+2028 and
/// U+2029 are `\N`, `\L` and `\P`; everything else is written as is.
pub(crate) fn escaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\0' => out.push_str("\\0"),
            '\u{85}' => out.push_str("\\N"),
            '\u{2028}' => out.push_str("\\L"),
            '\u{2029}' => out.push_str("\\P"),
            c if c.is_ascii_control() => {
                let _ = write!(out, "\\x{:02X}", u32::from(c));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// `PrimitiveData::serialize()` of a scalar.
fn scalar_text(v: FormatVersion, value: &Val) -> String {
    let v4 = v == FormatVersion::V4;
    match value {
        Val::Bool(b) => b.to_string(),
        Val::Int(i) => i.to_string(),
        Val::UInt(u) => u.to_string(),
        Val::Float(f) if v4 => fmt_float_v4(*f),
        Val::Float(f) => fmt_float(*f),
        Val::Float32(f) if v4 => fmt_float32_v4(*f),
        Val::Float32(f) => fmt_float(f64::from(*f)),
        // `std::showbase << std::hex` prints no prefix for zero.
        Val::Char(0) => "0".to_string(),
        Val::Char(c) => format!("{c:#x}"),
        other => panic!("not a primitive value: {other:?}"),
    }
}

/// `append_primitive_value`: the scalar text, except `char` and `wchar`, which use
/// `snprintf("0x%x")` and so print zero as `0x0`.
fn flow_element_text(v: FormatVersion, value: &Val) -> String {
    assert_primitive(value);
    match value {
        Val::Char(c) => format!("0x{c:x}"),
        other => scalar_text(v, other),
    }
}

fn assert_primitive(value: &Val) {
    assert!(
        matches!(
            value,
            Val::Bool(_)
                | Val::Int(_)
                | Val::UInt(_)
                | Val::Float(_)
                | Val::Float32(_)
                | Val::Char(_)
        ),
        "a PrimArray holds only Bool, Int, UInt, Float, Float32 and Char, not {value:?}"
    );
}

fn push_indent(out: &mut String, indent: usize) {
    out.extend(std::iter::repeat_n(' ', indent));
}
