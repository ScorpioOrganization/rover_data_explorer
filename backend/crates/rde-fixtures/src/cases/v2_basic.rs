//! `v2_basic`: the entries of `v1_basic` in format v2 (`type:` line, block lists).

use crate::entries::basic_case;
use crate::expected::Case;
use crate::names::NameStyle;
use crate::val::FormatVersion;

pub fn build(style: NameStyle) -> Case {
    basic_case("v2_basic", FormatVersion::V2, false, style)
}
