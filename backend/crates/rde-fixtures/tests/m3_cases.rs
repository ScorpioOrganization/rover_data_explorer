//! The fixture cases of M3 (M3.1): `m3_pose_gap`, `m3_bins` and `m3_v1_no_pose`, checked against
//! the values of the task table, read back through `rde-formats`.

mod common;

use common::read_generated;
use rde_formats::Value;

#[test]
fn m3_cases_are_registered() {
    let names = rde_fixtures::case_names();
    for n in ["m3_pose_gap", "m3_bins", "m3_v1_no_pose"] {
        assert!(names.contains(&n), "{n}");
    }
}

#[test]
fn m3_pose_gap_has_gap_in_pose() {
    let s = read_generated("m3_pose_gap");
    let t = s.record_times_s("robot_pose");
    assert_eq!(t.len(), 120);
    assert_eq!(t[59], 59.0);
    assert_eq!(t[60], 120.0);
}

#[test]
fn m3_v1_no_pose_has_no_type_lines_and_no_pose() {
    let s = read_generated("m3_v1_no_pose");
    assert!(s.entries().iter().all(|e| e.header.type_name.is_none()));
    assert!(!s.entries().iter().any(|e| e.name == "robot_pose"));
}
