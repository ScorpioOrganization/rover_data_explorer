//! `v1_basic`: one session, format v1, plain files, 60 s of the standard entries.

use crate::entries::basic_case;
use crate::expected::Case;
use crate::names::NameStyle;
use crate::val::FormatVersion;

pub fn build(style: NameStyle) -> Case {
    basic_case("v1_basic", FormatVersion::V1, false, style)
}
