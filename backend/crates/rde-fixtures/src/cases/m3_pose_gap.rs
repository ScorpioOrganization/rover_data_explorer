//! `m3_pose_gap`: one plain v3 session of 180 s whose `robot_pose` has a 60 s hole (M3.1). The
//! map and template tasks of M3 assert these values, so change them only together with those
//! tasks. Session `00000000000000000030_2026-11-29_10_00_00`.
//!
//! Every time is seconds after the session start (`start_timestamp` of every file) and every
//! header stamp equals the receive time:
//!
//! | Entry | Records |
//! |---|---|
//! | `robot_pose` | 1 Hz at 0..59 s and 120..179 s, none between. Before 60 s: position (0.5 t, 0, 0), identity orientation. From 120 s: position (1000 + 0.5 (t - 120), 0, 0), yaw of 90 degrees |
//! | `routerboard_base_link_2_4ghz` | every 3 s from 0 to 177 s. `signal_dbm` -60 before 60 s, -75 before 120 s, then -90; `link_up` false from 150 s to 165 s |
//! | `ping_2_4_ghz` | 1 Hz from 0 to 179 s, 5.0 before 60 s, then 50.0 |
//! | `vesc1_current` | 2 Hz from 0 to 179.5 s, 10.0 before 90 s, then 20.0 |
//! | `autonomy_manager_state` | 0 at 0 s, 1 at 10 s, 5 at 50 s, 1 at 130 s, 4 at 170 s |
//! | `errors_counter` | 0 at 0 s, 2 at 55 s, 3 at 170 s |
//! | `is_path_follower_enabled` | true at 0 s, false at 20 s, true at 30 s |
//! | `path_planner_set_goal` | (30, 0, 0) at 10 s, (1030, 0, 0) at 130 s |
//! | `path_planner_path` | (0, 0), (15, 0), (30, 0) at 10 s; (1005, 0), (1030, 0) at 130 s and again at 175 s; frame `map` |

use crate::entries::{
    Clock, EntryPlan, Rnd, SECOND_NS, build_entry, data_msg, float, float32, header_val,
    local_start, msg, periodic_times, state_msg, text, uint,
};
use crate::expected::{Case, Session};
use crate::names::{NameStyle, session_name};
use crate::val::{FormatVersion, Val};

const CASE: &str = "m3_pose_gap";
/// The 20 digit index of the session name.
const SESSION_INDEX: u64 = 30;
/// Seconds the session lasts (the last record is at 179.5 s).
const DURATION_S: f64 = 180.0;

// 0.707107 is the value of the task table (a 90 degree yaw rounded to six decimals), not pi or
// FRAC_1_SQRT_2: the fixture holds the printed text.
#[allow(clippy::approx_constant)]
pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case(CASE);
    let clock = Clock::random(&mut rnd);
    let mut session = Session::dir(&session_name(SESSION_INDEX, local_start(), style));
    let start = clock.start_ns;
    let plan =
        |name: &str, full_type: &str| EntryPlan::new(name, FormatVersion::V3, full_type, start);
    // times in s up to (not including) 180 s, every `period_s`
    let every = |period_s: f64| periodic_times(&clock, 0.0, period_s, DURATION_S - period_s / 2.0);
    let secs = |ns: i64| (ns - start) as f64 / SECOND_NS as f64;
    let mut entries = Vec::new();

    // robot_pose: a 60 s hole after t = 59
    let records = every(1.0)
        .into_iter()
        .filter(|&t| !(60.0..120.0).contains(&secs(t)))
        .map(|t| {
            let s = secs(t);
            let (x, orientation) = if s < 60.0 {
                (0.5 * s, quaternion(0.0, 1.0))
            } else {
                (1000.0 + 0.5 * (s - 120.0), quaternion(0.707_107, 0.707_107))
            };
            (t, pose_stamped(t, x, orientation))
        })
        .collect();
    entries
        .push(plan("robot_pose", "geometry_msgs/PoseStamped").shuffled_records(&mut rnd, records));

    let records = every(3.0)
        .into_iter()
        .map(|t| {
            let s = secs(t);
            let signal = if s < 60.0 {
                -60.0
            } else if s < 120.0 {
                -75.0
            } else {
                -90.0
            };
            let link_up = !(150.0..165.0).contains(&s);
            (t, routerboard_link(t, signal, link_up))
        })
        .collect();
    entries.push(
        plan(
            "routerboard_base_link_2_4ghz",
            "scorpio_interfaces/RouterboardLink",
        )
        .shuffled_records(&mut rnd, records),
    );

    let records = every(1.0)
        .into_iter()
        .map(|t| {
            let ping = if secs(t) < 60.0 { 5.0 } else { 50.0 };
            (t, data_msg(float32(ping)))
        })
        .collect();
    entries.push(plan("ping_2_4_ghz", "std_msgs/Float32").records(records));

    let records = every(0.5)
        .into_iter()
        .map(|t| {
            let amps = if secs(t) < 90.0 { 10.0 } else { 20.0 };
            (t, data_msg(float32(amps)))
        })
        .collect();
    entries.push(plan("vesc1_current", "std_msgs/Float32").records(records));

    let records = [(0.0, 0), (10.0, 1), (50.0, 5), (130.0, 1), (170.0, 4)]
        .into_iter()
        .map(|(s, v)| (clock.at_s(s), state_msg(v)))
        .collect();
    entries.push(
        plan(
            "autonomy_manager_state",
            "scorpio_interfaces/AutonomyManagerState",
        )
        .records(records),
    );

    let records = [(0.0, 0), (55.0, 2), (170.0, 3)]
        .into_iter()
        .map(|(s, v)| (clock.at_s(s), data_msg(uint(v))))
        .collect();
    entries.push(plan("errors_counter", "std_msgs/UInt16").records(records));

    let records = [(0.0, true), (20.0, false), (30.0, true)]
        .into_iter()
        .map(|(s, v)| (clock.at_s(s), data_msg(Val::Bool(v))))
        .collect();
    entries.push(plan("is_path_follower_enabled", "std_msgs/Bool").records(records));

    let records = [(10.0, 30.0), (130.0, 1030.0)]
        .into_iter()
        .map(|(s, x)| (clock.at_s(s), pose(x, quaternion(0.0, 1.0))))
        .collect();
    entries.push(
        plan("path_planner_set_goal", "geometry_msgs/Pose").shuffled_records(&mut rnd, records),
    );

    // The cut tail rule (decision 0015) drops a last record whose block list is shorter than
    // in the record before it, so a file ending with the 2 pose path after the 3 pose one would
    // lose its record at 130 s. The planner publishes the path again at 175 s (same 2 poses), which
    // makes the 130 s record a complete record in the middle of the file.
    let records = [
        (10.0, vec![0.0, 15.0, 30.0]),
        (130.0, vec![1005.0, 1030.0]),
        (175.0, vec![1005.0, 1030.0]),
    ]
    .into_iter()
    .map(|(s, xs)| {
        let t = clock.at_s(s);
        (t, path(t, &xs))
    })
    .collect();
    entries.push(plan("path_planner_path", "nav_msgs/Path").shuffled_records(&mut rnd, records));

    for entry in &entries {
        session.add_entry(&entry.name, build_entry(entry));
    }
    let mut case = Case::new(CASE);
    case.sessions.push(session);
    case
}

/// `geometry_msgs/Quaternion` with x = y = 0.
fn quaternion(z: f64, w: f64) -> Val {
    msg([
        ("x", float(0.0)),
        ("y", float(0.0)),
        ("z", float(z)),
        ("w", float(w)),
    ])
}

/// `geometry_msgs/Pose` at (x, 0, 0).
fn pose(x: f64, orientation: Val) -> Val {
    msg([
        (
            "position",
            msg([("x", float(x)), ("y", float(0.0)), ("z", float(0.0))]),
        ),
        ("orientation", orientation),
    ])
}

/// `geometry_msgs/PoseStamped` in frame `map`, stamped with the receive time.
fn pose_stamped(recv_ns: i64, x: f64, orientation: Val) -> Val {
    msg([
        ("header", header_val(recv_ns, "map")),
        ("pose", pose(x, orientation)),
    ])
}

/// `nav_msgs/Path` in frame `map` with poses at (x, 0, 0), all stamped with the receive time.
fn path(recv_ns: i64, xs: &[f64]) -> Val {
    let poses = xs
        .iter()
        .map(|&x| pose_stamped(recv_ns, x, quaternion(0.0, 1.0)))
        .collect();
    msg([
        ("header", header_val(recv_ns, "map")),
        ("poses", Val::Array(poses)),
    ])
}

/// `scorpio_interfaces/RouterboardLink` of the router in front of the rover.
fn routerboard_link(recv_ns: i64, signal_dbm: f64, link_up: bool) -> Val {
    msg([
        ("header", header_val(recv_ns, "")),
        ("ip_address", text("192.0.2.3")),
        ("router_connected", Val::Bool(true)),
        ("link_up", Val::Bool(link_up)),
        ("interface", text("wlan1")),
        ("mac_address", text("AA:BB:CC:DD:EE:FF")),
        ("signal_dbm", float32(signal_dbm)),
        ("tx_rate_mbps", float32(100.0)),
        ("rx_rate_mbps", float32(100.0)),
        ("tx_throughput_bps", float(1000.0)),
        ("rx_throughput_bps", float(1000.0)),
    ])
}
