//! `drive_short_v3`: the session of the v0.1 end to end test (M2.21,
//! `frontend/e2e/v01-debug-drive.spec.ts`): one plain v3 session of 10 minutes,
//! `00000000000000000001_2026-11-29_11_00_00`, a name distinct from the sample session. The test
//! steps depend on the counts and times below, so change them only together with the spec.
//!
//! Every time is from the session start (`start_timestamp` of every file):
//!
//! | Entry | Records |
//! |---|---|
//! | `vesc1_current` | every 0.5 s from 0 to 600 s (1201) at 5.0 A, one sample of 42.0 at 300 s |
//! | `vesc1_temperature` | every 10 s from 0 to 600 s (61) |
//! | `autonomy_manager_state` | on change: EXECUTE at 30 s, HALT at 180 s, EXECUTE at 240 s, FINISH at 540 s |
//! | `errors_counter` | 0 at 0 s, 1 at 180 s |
//! | `robot_pose` | every 1 s from 0 to 600 s (601), header stamps 0 to 90 ms before the receive time |
//! | `rover_can_driver_devices_status` | every 3 s from 0 to 600 s (201), devices `left_front` and `right_front` |
//! | `path_planner_cancel_path` | header only (`std_msgs/Empty`, no records) |

use chrono::TimeDelta;

use crate::entries::{
    Clock, EntryPlan, Rnd, SECOND_NS, build_entry, data_msg, float32, local_start, msg,
    periodic_records, periodic_times, pose_stamped, stamp_before, state_msg, text, uint,
};
use crate::expected::{Case, Session};
use crate::names::{NameStyle, session_name};
use crate::val::{FormatVersion, Val};

const CASE: &str = "drive_short_v3";
/// The 20 digit index of the session name (the sample session has index 0).
const SESSION_INDEX: u64 = 1;
/// Hours after [`local_start`] (10:00:00 local) the session starts: 11:00:00 local.
const START_AFTER_H: i64 = 1;
/// Seconds the session lasts.
const DURATION_S: f64 = 600.0;
/// `vesc1_current` in A, and the one spike and its time in s.
const CURRENT_A: f64 = 5.0;
const SPIKE_A: f64 = 42.0;
const SPIKE_S: f64 = 300.0;
/// `AutonomyManagerState` constants (schemas/msgs/scorpio_interfaces/msg/AutonomyManagerState.msg).
const EXECUTE: u64 = 1;
const HALT: u64 = 2;
const FINISH: u64 = 4;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case(CASE);
    // the case's fixed sub tick offset, one hour after the other cases' start
    let offset = Clock::random(&mut rnd);
    let clock = Clock {
        start_ns: offset.start_ns + START_AFTER_H * 3600 * SECOND_NS,
    };
    let start_local = local_start() + TimeDelta::hours(START_AFTER_H);
    let mut session = Session::dir(&session_name(SESSION_INDEX, start_local, style));
    let start = clock.start_ns;
    let every = |period_s: f64| periodic_times(&clock, 0.0, period_s, DURATION_S);
    let plan =
        |name: &str, full_type: &str| EntryPlan::new(name, FormatVersion::V3, full_type, start);

    let spike_ns = clock.at_s(SPIKE_S);
    let records = every(0.5)
        .into_iter()
        .map(|t| {
            let amps = if t == spike_ns { SPIKE_A } else { CURRENT_A };
            (t, data_msg(float32(amps)))
        })
        .collect();
    let mut entries = vec![plan("vesc1_current", "std_msgs/Float32").records(records)];

    let times = every(10.0);
    let records = periodic_records(&mut rnd, &times, |r, _, _| {
        data_msg(float32((r.float(35.0, 45.0) * 10.0).round() / 10.0))
    });
    entries.push(plan("vesc1_temperature", "std_msgs/Float32").records(records));

    let records = [
        (30.0, EXECUTE),
        (180.0, HALT),
        (240.0, EXECUTE),
        (540.0, FINISH),
    ]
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

    let records = [(0.0, 0), (180.0, 1)]
        .into_iter()
        .map(|(s, v)| (clock.at_s(s), data_msg(uint(v))))
        .collect();
    entries.push(plan("errors_counter", "std_msgs/UInt16").records(records));

    let times = every(1.0);
    let records = periodic_records(&mut rnd, &times, |r, t, k| {
        let stamp = stamp_before(r, t);
        pose_stamped(r, stamp, k)
    });
    entries
        .push(plan("robot_pose", "geometry_msgs/PoseStamped").shuffled_records(&mut rnd, records));

    let times = every(3.0);
    let records = periodic_records(&mut rnd, &times, |r, _, k| can_status(r, k));
    entries.push(
        plan(
            "rover_can_driver_devices_status",
            "scorpio_interfaces/CbHeartbeatStatusArray",
        )
        .shuffled_records(&mut rnd, records),
    );

    entries.push(plan("path_planner_cancel_path", "std_msgs/Empty"));

    for entry in &entries {
        session.add_entry(&entry.name, build_entry(entry));
    }
    let mut case = Case::new(CASE);
    case.sessions.push(session);
    case
}

/// `scorpio_interfaces/CbHeartbeatStatusArray` with the two front drive boards, both alive.
fn can_status(rnd: &mut Rnd, k: u64) -> Val {
    let devices = [("left_front", 1), ("right_front", 2)]
        .into_iter()
        .map(|(name, id)| {
            msg([
                ("any_heartbeat_received", Val::Bool(true)),
                ("restart_counter", uint(0)),
                ("time_from_last_restart", float32(500.0 + k as f64 * 3.0)),
                (
                    "time_from_last_heartbeat",
                    float32(rnd.float(0.0005, 0.0015)),
                ),
                ("device_name", text(name)),
                ("device_type", text("vesc")),
                ("can_id", uint(id)),
            ])
        })
        .collect();
    msg([("data", Val::Array(devices))])
}
