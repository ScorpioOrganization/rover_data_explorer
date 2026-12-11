//! `m3_bins`: one plain v3 session of 5 s with a made up `Probe` entry for the 2D bins of the map
//! widgets (M3.1). Session `00000000000000000031_2026-11-29_11_00_00`. Later M3 tasks assert
//! these values, so change them only together with those tasks.
//!
//! Every time is seconds after the session start; header stamps do not exist (no header field).
//!
//! | Entry | Records |
//! |---|---|
//! | `probe` (`rde_test_msgs/Probe`, not in the registry) | t = 0: x 1, y 1, v -70; t = 1, 2, 3: x 3, y 1, v -60, -80, -90; t = 4, 5: x 3, y 3, v -50, -70 |
//! | `autonomy_manager_state` | t = 0..5: state 0, 1, 2, 1, 5, 1 (IDLE, EXECUTE, HALT, EXECUTE, CANCEL, EXECUTE) |
//!
//! `x`, `y` and `v` are floats (printed `1.000000`), so the inferred columns are Float: an Int
//! column without a `bin` setting would be categorical.

use chrono::TimeDelta;

use crate::entries::{
    Clock, EntryPlan, Rnd, SECOND_NS, build_entry, float, local_start, msg, state_msg,
};
use crate::expected::{Case, Session};
use crate::names::{NameStyle, session_name};
use crate::val::FormatVersion;

const CASE: &str = "m3_bins";
/// The 20 digit index of the session name.
const SESSION_INDEX: u64 = 31;
/// Hours after [`local_start`] (10:00:00 local) the session starts: 11:00:00 local.
const START_AFTER_H: i64 = 1;

/// `(t in s, x, y, v)` of the `probe` records.
const PROBES: [(f64, f64, f64, f64); 6] = [
    (0.0, 1.0, 1.0, -70.0),
    (1.0, 3.0, 1.0, -60.0),
    (2.0, 3.0, 1.0, -80.0),
    (3.0, 3.0, 1.0, -90.0),
    (4.0, 3.0, 3.0, -50.0),
    (5.0, 3.0, 3.0, -70.0),
];
/// `AutonomyManagerState.state` at t = 0..5 s.
const STATES: [u64; 6] = [0, 1, 2, 1, 5, 1];

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case(CASE);
    let offset = Clock::random(&mut rnd);
    let clock = Clock {
        start_ns: offset.start_ns + START_AFTER_H * 3600 * SECOND_NS,
    };
    let start_local = local_start() + TimeDelta::hours(START_AFTER_H);
    let mut session = Session::dir(&session_name(SESSION_INDEX, start_local, style));
    let start = clock.start_ns;
    let plan =
        |name: &str, full_type: &str| EntryPlan::new(name, FormatVersion::V3, full_type, start);

    let records = PROBES
        .iter()
        .map(|&(s, x, y, v)| {
            let probe = msg([("x", float(x)), ("y", float(y)), ("v", float(v))]);
            (clock.at_s(s), probe)
        })
        .collect();
    let probe = plan("probe", "rde_test_msgs/Probe").shuffled_records(&mut rnd, records);

    let records = STATES
        .iter()
        .enumerate()
        .map(|(s, &state)| (clock.at_s(s as f64), state_msg(state)))
        .collect();
    let state = plan(
        "autonomy_manager_state",
        "scorpio_interfaces/AutonomyManagerState",
    )
    .records(records);

    for entry in [&probe, &state] {
        session.add_entry(&entry.name, build_entry(entry));
    }
    let mut case = Case::new(CASE);
    case.sessions.push(session);
    case
}
