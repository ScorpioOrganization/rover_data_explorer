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
    /// `float32` and `float64` (`NumericData` holding `long double`), printed with
    /// `std::to_string` rules, see [`fmt_float`]. A `float32` is given as its exact `f64` value.
    Float(f64),
    /// `char`, `wchar` and `octet` scalars (`CharData`): hex with `0x`, zero prints as `0`. As
    /// an element of a v3 primitive array (`char` and `wchar` only) zero prints as `0x0`.
    Char(u32),
    /// `string` (`StringData`): quoted without escaping, or a `|` block when it holds a newline.
    Str(String),
    /// `wstring` and unknown field types: the string `"<unsupported type>"`.
    Unsupported,
    /// A message (`DataObject`): its fields in the order given. The recorder iterates an
    /// `std::unordered_map`, so the real order looks random; callers shuffle.
    Msg(Vec<(String, Val)>),
    /// An array of `Bool`, `Int`, `UInt`, `Float` or `Char`: one flow list in v3
    /// (`PrimitiveArrayData`), a block list of scalars in v1 and v2.
    PrimArray(Vec<Val>),
    /// An array of strings or messages (`DataArray`): a block list in every version.
    Array(Vec<Val>),
}

/// Text of the value `"<unsupported type>"` that the deserializer stores for `wstring` fields.
pub(crate) const UNSUPPORTED: &str = "<unsupported type>";

/// `std::to_string` of a floating point value, which is `printf("%Lf")` (glibc): six decimals,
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
