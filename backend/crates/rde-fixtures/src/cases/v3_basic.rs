//! `v3_basic`: the entries of `v1_basic` in format v3 (flow lists), plus `machine_resources`,
//! `routerboard_base_link_2_4ghz` and `path_planner_state` (one record).

use crate::entries::basic_case;
use crate::expected::Case;
use crate::names::NameStyle;
use crate::val::FormatVersion;

pub fn build(style: NameStyle) -> Case {
    basic_case("v3_basic", FormatVersion::V3, true, style)
}
