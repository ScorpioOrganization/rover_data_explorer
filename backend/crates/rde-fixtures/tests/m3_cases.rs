//! The fixture cases of M3 (M3.1): `m3_pose_gap`, `m3_bins` and `m3_v1_no_pose`, checked against
//! the values of the task table, read back through `rde-formats`.

mod common;

use common::{ReadSession, read_generated};
use rde_formats::RawRecord;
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

// ---------------------------------------------------------------------------------------------
// Values of the tables of the task (later M3 tasks assert them)
// ---------------------------------------------------------------------------------------------

/// The record of `name` received `t` seconds after the start.
fn at<'a>(s: &'a ReadSession, name: &str, t: f64) -> &'a RawRecord {
    let i = s
        .record_times_s(name)
        .iter()
        .position(|&x| x == t)
        .unwrap_or_else(|| panic!("{name}: no record at {t} s"));
    &s.entry(name).unwrap().records[i]
}

/// A numeric field (any number kind) as `f64`.
fn num(r: &RawRecord, path: &str) -> f64 {
    match r
        .value
        .get(path)
        .unwrap_or_else(|| panic!("no field {path}"))
    {
        Value::Float(f) => *f,
        Value::Int(i) => *i as f64,
        Value::UInt(u) => *u as f64,
        other => panic!("{path}: not a number: {other:?}"),
    }
}

fn flag(r: &RawRecord, path: &str) -> bool {
    match r
        .value
        .get(path)
        .unwrap_or_else(|| panic!("no field {path}"))
    {
        Value::Bool(b) => *b,
        other => panic!("{path}: not a bool: {other:?}"),
    }
}

fn string<'a>(r: &'a RawRecord, path: &str) -> &'a str {
    match r
        .value
        .get(path)
        .unwrap_or_else(|| panic!("no field {path}"))
    {
        Value::Text(t) => t,
        other => panic!("{path}: not a string: {other:?}"),
    }
}

/// Field `path` of the record at each of `times`, as numbers.
fn series(s: &ReadSession, name: &str, times: &[f64], path: &str) -> Vec<f64> {
    times.iter().map(|&t| num(at(s, name, t), path)).collect()
}

// 0.707107 is the printed value of the task table, not FRAC_1_SQRT_2.
#[allow(clippy::approx_constant)]
#[test]
fn m3_pose_gap_pose_values() {
    let s = read_generated("m3_pose_gap");
    let x = |t: f64| num(at(&s, "robot_pose", t), "pose.position.x");
    assert_eq!(
        [x(0.0), x(59.0), x(120.0), x(179.0)],
        [0.0, 29.5, 1000.0, 1029.5]
    );
    let first = at(&s, "robot_pose", 59.0);
    let second = at(&s, "robot_pose", 120.0);
    for (r, z, w) in [(first, 0.0, 1.0), (second, 0.707_107, 0.707_107)] {
        assert_eq!(num(r, "pose.orientation.x"), 0.0);
        assert_eq!(num(r, "pose.orientation.y"), 0.0);
        assert_eq!(num(r, "pose.orientation.z"), z);
        assert_eq!(num(r, "pose.orientation.w"), w);
        assert_eq!(num(r, "pose.position.y"), 0.0);
        assert_eq!(num(r, "pose.position.z"), 0.0);
        assert_eq!(string(r, "header.frame_id"), "map");
        // the header stamp equals the receive time
        let stamp = num(r, "header.stamp.sec") as i64 * 1_000_000_000
            + num(r, "header.stamp.nanosec") as i64;
        assert_eq!(stamp, r.recv_ns);
    }
}

#[test]
fn m3_pose_gap_link_values() {
    let s = read_generated("m3_pose_gap");
    let name = "routerboard_base_link_2_4ghz";
    let signal = |ts: &[f64]| series(&s, name, ts, "signal_dbm");
    assert_eq!(signal(&[0.0, 57.0]), [-60.0, -60.0]);
    assert_eq!(signal(&[60.0, 117.0]), [-75.0, -75.0]);
    assert_eq!(signal(&[120.0, 177.0]), [-90.0, -90.0]);
    let up = |t: f64| flag(at(&s, name, t), "link_up");
    assert_eq!(
        [up(147.0), up(150.0), up(162.0), up(165.0)],
        [true, false, false, true]
    );
    let r = at(&s, name, 150.0);
    assert!(flag(r, "router_connected"));
    assert_eq!(string(r, "ip_address"), "192.0.2.3");
    assert_eq!(string(r, "interface"), "wlan1");
    assert_eq!(string(r, "mac_address"), "AA:BB:CC:DD:EE:FF");
    for field in ["tx_rate_mbps", "rx_rate_mbps"] {
        assert_eq!(num(r, field), 100.0, "{field}");
    }
    for field in ["tx_throughput_bps", "rx_throughput_bps"] {
        assert_eq!(num(r, field), 1000.0, "{field}");
    }
}

#[test]
fn m3_pose_gap_scalar_and_event_values() {
    let s = read_generated("m3_pose_gap");
    assert_eq!(
        series(&s, "ping_2_4_ghz", &[0.0, 59.0, 60.0, 179.0], "data"),
        [5.0, 5.0, 50.0, 50.0]
    );
    assert_eq!(
        series(&s, "vesc1_current", &[0.0, 89.5, 90.0, 179.5], "data"),
        [10.0, 10.0, 20.0, 20.0]
    );
    // no state 6 (ruling R-M3-1): the codes are IDLE 0, EXECUTE 1, CANCEL 5, FINISH 4
    let states = [0.0, 10.0, 50.0, 130.0, 170.0];
    assert_eq!(s.record_times_s("autonomy_manager_state"), states);
    assert_eq!(
        series(&s, "autonomy_manager_state", &states, "state"),
        [0.0, 1.0, 5.0, 1.0, 4.0]
    );
    assert_eq!(
        series(&s, "errors_counter", &[0.0, 55.0, 170.0], "data"),
        [0.0, 2.0, 3.0]
    );
    let enabled = [0.0, 20.0, 30.0].map(|t| flag(at(&s, "is_path_follower_enabled", t), "data"));
    assert_eq!(enabled, [true, false, true]);
    assert_eq!(
        series(&s, "path_planner_set_goal", &[10.0, 130.0], "position.x"),
        [30.0, 1030.0]
    );
    for t in [10.0, 130.0] {
        let r = at(&s, "path_planner_set_goal", t);
        assert_eq!(num(r, "position.y"), 0.0);
        assert_eq!(num(r, "position.z"), 0.0);
        assert_eq!(num(r, "orientation.z"), 0.0);
        assert_eq!(num(r, "orientation.w"), 1.0);
    }
}

#[test]
fn m3_pose_gap_path_values() {
    let s = read_generated("m3_pose_gap");
    let xs = |t: f64| -> Vec<f64> {
        let r = at(&s, "path_planner_path", t);
        assert_eq!(string(r, "header.frame_id"), "map");
        let Some(Value::List(poses)) = r.value.get("poses") else {
            panic!("poses is not a list");
        };
        poses
            .iter()
            .map(|p| {
                let rec = RawRecord {
                    recv_ns: 0,
                    value: p.clone(),
                };
                assert_eq!(string(&rec, "header.frame_id"), "map");
                assert_eq!(num(&rec, "pose.position.y"), 0.0);
                num(&rec, "pose.position.x")
            })
            .collect()
    };
    assert_eq!(xs(10.0), [0.0, 15.0, 30.0]);
    assert_eq!(xs(130.0), [1005.0, 1030.0]);
    assert_eq!(xs(175.0), [1005.0, 1030.0]);
}

#[test]
fn m3_bins_values() {
    let s = read_generated("m3_bins");
    let times = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0];
    assert_eq!(
        series(&s, "probe", &times, "x"),
        [1.0, 3.0, 3.0, 3.0, 3.0, 3.0]
    );
    assert_eq!(
        series(&s, "probe", &times, "y"),
        [1.0, 1.0, 1.0, 1.0, 3.0, 3.0]
    );
    assert_eq!(
        series(&s, "probe", &times, "v"),
        [-70.0, -60.0, -80.0, -90.0, -50.0, -70.0]
    );
    assert_eq!(
        s.entry("probe").unwrap().header.type_name.as_deref(),
        Some("Probe")
    );
    assert_eq!(
        series(&s, "autonomy_manager_state", &times, "state"),
        [0.0, 1.0, 2.0, 1.0, 5.0, 1.0]
    );
}

#[test]
fn m3_v1_no_pose_values() {
    let s = read_generated("m3_v1_no_pose");
    assert_eq!(
        series(&s, "vesc1_current", &[0.0, 19.5], "data"),
        [12.5, 12.5]
    );
    assert_eq!(
        series(&s, "errors_counter", &[0.0, 12.0], "data"),
        [0.0, 1.0]
    );
    let r = at(&s, "machine_resources", 18.0);
    assert_eq!(string(r, "hostname"), "orin");
    assert_eq!(num(r, "cpu_temp"), 55.0);
    assert_eq!(num(r, "ram_used"), 4000.0);
    for field in [
        "ram_total",
        "ram_available",
        "network_received_bps",
        "network_sent_bps",
        "disk_total_mb",
        "disk_used_mb",
        "disk_available_mb",
    ] {
        assert_eq!(num(r, field), 0.0, "{field}");
    }
    // numbers below 256 read as a byte list
    let cpu = r.value.get("cpu_percent");
    assert_eq!(cpu, Some(&Value::Bytes(vec![10, 20, 30, 40])));
    let link = at(&s, "routerboard_base_link_2_4ghz", 18.0);
    assert_eq!(num(link, "signal_dbm"), -65.0);
    assert!(flag(link, "link_up"));
    assert!(flag(link, "router_connected"));
    assert_eq!(string(link, "ip_address"), "192.0.2.3");
}
