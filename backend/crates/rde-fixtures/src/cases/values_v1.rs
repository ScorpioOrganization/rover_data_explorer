//! `values_v1`: the v1 forms of the entries of `values_v3` (block lists for primitive arrays, an
//! empty primitive array as `key:`, char block list with `- 0`, octets as hex elements).

use super::values_v3::values_case;
use crate::expected::Case;
use crate::names::NameStyle;
use crate::val::FormatVersion;

pub fn build(style: NameStyle) -> Case {
    values_case("values_v1", FormatVersion::V1, style)
}
