//! Message values as the recorder's serializer sees them, and its number formatting.

/// Version of the record format of one file (docs/data-formats.md, "Format versions").
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FormatVersion {
    /// No `type:` line in the header; primitive arrays as block lists (until the second format).
    V1,
    /// `type:` line; primitive arrays as block lists (second format).
    V2,
    /// `type:` line; primitive arrays as one flow list (third format).
    V3,
    /// Like v3, with `  format_version: 4` in the header, shortest round trip floats, `.nan`,
    /// `.inf` and `-.inf`, and every string on one line, YAML escaped (`rdm-yaml-v4`).
    V4,
}

/// A message value as rover_data_manager's serializer sees it (`serializer.hpp`, built by
/// `ros_generic_deserializer.cpp`).
#[derive(Clone, Debug, PartialEq)]
pub enum Val {
    /// `bool` (`BoolData`): `true` or `false`.
    Bool(bool),
    /// Signed integers (`NumericData` holding `int64_t`): decimal.
    Int(i64),
    /// Unsigned integers and `uint8` (`NumericData` holding `uint64_t`): decimal. In a v3
    /// primitive array an `octet` element is also printed in decimal, so it is a `UInt` there.
    UInt(u64),
    /// `float64` (`NumericData` holding `long double`), printed with
    /// `std::to_string` rules, see [`fmt_float`] (v1 to v3), or as the shortest round trip text,
    /// see [`fmt_float_v4`] (v4). A `float32` is a [`Val::Float32`].
    Float(f64),
    /// `float32` (`NumericData` holding `long double` that came from a `float`). Printed like
    /// `Float(f64::from(f))` in v1 to v3; v4 prints the shortest text that reads back to the same
    /// `f32` (`std::to_chars` on a `float`), which differs from the one of the widened `f64`.
    Float32(f32),
    /// `char`, `wchar` and `octet` scalars (`CharData`): hex with `0x`, zero prints as `0`. As
    /// an element of a v3 primitive array (`char` and `wchar` only) zero prints as `0x0`.
    Char(u32),
    /// `string` (`StringData`): quoted without escaping, or a `|` block when it holds a newline
    /// (v1 to v3); one YAML double quoted line (v4).
    Str(String),
    /// `wstring` and unknown field types: the string `"<unsupported type>"`.
    Unsupported,
    /// A message (`DataObject`): its fields in the order given. The recorder iterates an
    /// `std::unordered_map`, so the real order looks random; callers shuffle.
    Msg(Vec<(String, Val)>),
    /// An array of `Bool`, `Int`, `UInt`, `Float`, `Float32` or `Char`: one flow list in v3 and v4
    /// (`PrimitiveArrayData`), a block list of scalars in v1 and v2.
    PrimArray(Vec<Val>),
    /// An array of strings or messages (`DataArray`): a block list in every version.
    Array(Vec<Val>),
}

/// Text of the value `"<unsupported type>"` that the deserializer stores for `wstring` fields.
pub(crate) const UNSUPPORTED: &str = "<unsupported type>";

/// `std::to_string` of a floating point value (v1 to v3), which is `printf("%Lf")` (glibc): six decimals,
/// exact ties to even, `-0.000000` for negative values that round to zero, `nan` or `-nan` by the
/// sign bit, `inf`, `-inf`.
pub fn fmt_float(v: f64) -> String {
    if v.is_nan() {
        return if v.is_sign_negative() { "-nan" } else { "nan" }.to_string();
    }
    if v.is_infinite() {
        return if v < 0.0 { "-inf" } else { "inf" }.to_string();
    }
    // Rust formats the exact binary value and rounds exact ties to even, as glibc does.
    format!("{v:.6}")
}

/// A float64 as the v4 recorder writes it: `std::to_chars` shortest round trip text
/// (`0.1 + 0.2` -> `0.30000000000000004`, `1e-7` -> `1e-07`, `1e21` -> `1e+21`), `.0` appended
/// to a value that would read back as an integer (`100.0`), and `.nan`, `.inf`, `-.inf`.
pub fn fmt_float_v4(v: f64) -> String {
    if v.is_nan() || v.is_infinite() {
        return special_v4(v.is_nan(), v.is_sign_negative());
    }
    shortest_v4(&format!("{:e}", v.abs()), v.is_sign_negative())
}

/// A float32 as the v4 recorder writes it: [`fmt_float_v4`] rules on the shortest text that reads
/// back to the same `f32` (`0.1f` -> `0.1`, `16777216.0f` -> `16777216.0`).
pub fn fmt_float32_v4(v: f32) -> String {
    if v.is_nan() || v.is_infinite() {
        return special_v4(v.is_nan(), v.is_sign_negative());
    }
    shortest_v4(&format!("{:e}", v.abs()), v.is_sign_negative())
}

fn special_v4(nan: bool, negative: bool) -> String {
    match (nan, negative) {
        (true, _) => ".nan",
        (false, false) => ".inf",
        (false, true) => "-.inf",
    }
    .to_string()
}

/// `sci` is Rust's `{:e}` of a finite non negative value, which holds the shortest round trip
/// digits (`3.0000000000000004e-1`). `std::to_chars` without a format picks the shorter of the
/// fixed and the scientific text, the fixed one on a tie; the scientific exponent has a sign and
/// at least two digits.
fn shortest_v4(sci: &str, negative: bool) -> String {
    let (mantissa, exponent) = sci.split_once('e').expect("{:e} has an exponent");
    let exponent: i32 = exponent.parse().expect("{:e} exponent is an integer");
    let digits: String = mantissa.chars().filter(|&c| c != '.').collect();
    let n = digits.len() as i32;
    let fixed = if exponent >= 0 {
        if n <= exponent + 1 {
            format!("{digits}{}", "0".repeat((exponent + 1 - n) as usize))
        } else {
            let (whole, fraction) = digits.split_at((exponent + 1) as usize);
            format!("{whole}.{fraction}")
        }
    } else {
        format!("0.{}{digits}", "0".repeat((-exponent - 1) as usize))
    };
    let scientific = format!(
        "{}{}{}e{}{:02}",
        &digits[..1],
        if n > 1 { "." } else { "" },
        &digits[1..],
        if exponent < 0 { '-' } else { '+' },
        exponent.abs()
    );
    let mut text = if fixed.len() <= scientific.len() {
        fixed
    } else {
        scientific
    };
    if !text.contains(['.', 'e']) {
        text.push_str(".0");
    }
    if negative {
        text.insert(0, '-');
    }
    text
}
