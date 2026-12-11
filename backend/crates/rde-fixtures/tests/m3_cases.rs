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

#[test]
fn m3_pose_gap_other_entries_have_the_planned_counts() {
    let s = read_generated("m3_pose_gap");
    let count = |name: &str| s.record_times_s(name).len();
    assert_eq!(count("routerboard_base_link_2_4ghz"), 60);
    assert_eq!(count("ping_2_4_ghz"), 180);
    assert_eq!(count("vesc1_current"), 360);
    assert_eq!(count("autonomy_manager_state"), 5);
    assert_eq!(count("errors_counter"), 3);
    assert_eq!(count("is_path_follower_enabled"), 3);
    assert_eq!(count("path_planner_set_goal"), 2);
    // the 130 s path is kept by the cut tail rule only because a copy of it follows at 175 s
    assert_eq!(s.record_times_s("path_planner_path"), [10.0, 130.0, 175.0]);
}

#[test]
fn m3_bins_probe_columns_are_floats() {
    let s = read_generated("m3_bins");
    assert_eq!(s.record_times_s("probe"), [0.0, 1.0, 2.0, 3.0, 4.0, 5.0]);
    assert_eq!(s.record_times_s("autonomy_manager_state").len(), 6);
    let probe = s.entry("probe").unwrap();
    let values: Vec<_> = probe
        .records
        .iter()
        .map(|r| r.value.get("v").unwrap().clone())
        .collect();
    let want = [-70.0, -60.0, -80.0, -90.0, -50.0, -70.0].map(Value::Float);
    assert_eq!(values, want);
}

#[test]
fn m3_v1_no_pose_has_the_planned_entries() {
    let s = read_generated("m3_v1_no_pose");
    assert_eq!(s.record_times_s("vesc1_current").len(), 40);
    assert_eq!(s.record_times_s("errors_counter"), [0.0, 12.0]);
    assert_eq!(s.record_times_s("machine_resources").len(), 7);
    assert_eq!(s.record_times_s("routerboard_base_link_2_4ghz").len(), 7);
}
