//! `m3_v1_no_pose`: one plain v1 session of 20 s without `robot_pose` and without `type:` lines
//! (M3.1), for the map widgets' empty state and the type fallback of v1 files. Session
//! `00000000000000000032_2026-03-21_23_20_39`. Later M3 tasks assert these values, so change
//! them only together with those tasks.
//!
//! Every time is seconds after the session start; header stamps equal the receive time:
//!
//! | Entry | Records |
//! |---|---|
//! | `vesc1_current` | 2 Hz from 0 to 19.5 s, 12.5 |
//! | `errors_counter` | 0 at 0 s, 1 at 12 s |
//! | `machine_resources` | every 3 s from 0 to 18 s: `cpu_percent` [10, 20, 30, 40], `cpu_temp` 55.0, `ram_used` 4000, `hostname` "orin", the other numbers 0 |
//! | `routerboard_base_link_2_4ghz` | every 3 s from 0 to 18 s: `signal_dbm` -65.0, `link_up` true |

use chrono::NaiveDate;

use crate::entries::{
    Clock, EntryPlan, Rnd, SECOND_NS, build_entry, data_msg, float, float32, header_val, msg,
    periodic_times, text, time_val, uint,
};
use crate::expected::{Case, Session};
use crate::names::{NameStyle, session_name};
use crate::val::{FormatVersion, Val};

const CASE: &str = "m3_v1_no_pose";
/// The 20 digit index of the session name.
const SESSION_INDEX: u64 = 32;
/// Seconds the last record of the 2 Hz entry is after the start, and the end of the 3 s entries.
const LAST_S: f64 = 19.5;
const LAST_3S: f64 = 18.0;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case(CASE);
    // 2026-03-21 23:20:39 local (UTC+1, CET: summer time starts a week later)
    let start_local = NaiveDate::from_ymd_opt(2026, 3, 21)
        .expect("valid date")
        .and_hms_opt(23, 20, 39)
        .expect("valid time");
    let offset = Clock::random(&mut rnd);
    let clock = Clock {
        start_ns: (start_local.and_utc().timestamp() - 3600) * SECOND_NS
            + (offset.start_ns % SECOND_NS),
    };
    let mut session = Session::dir(&session_name(SESSION_INDEX, start_local, style));
    let start = clock.start_ns;
    let plan =
        |name: &str, full_type: &str| EntryPlan::new(name, FormatVersion::V1, full_type, start);

    let records = periodic_times(&clock, 0.0, 0.5, LAST_S)
        .into_iter()
        .map(|t| (t, data_msg(float32(12.5))))
        .collect();
    let current = plan("vesc1_current", "std_msgs/Float32").records(records);

    let records = [(0.0, 0), (12.0, 1)]
        .into_iter()
        .map(|(s, v)| (clock.at_s(s), data_msg(uint(v))))
        .collect();
    let errors = plan("errors_counter", "std_msgs/UInt16").records(records);

    let records = periodic_times(&clock, 0.0, 3.0, LAST_3S)
        .into_iter()
        .map(|t| (t, machine_resources(t)))
        .collect();
    let resources = plan("machine_resources", "scorpio_interfaces/MachineResources")
        .shuffled_records(&mut rnd, records);

    let records = periodic_times(&clock, 0.0, 3.0, LAST_3S)
        .into_iter()
        .map(|t| (t, routerboard_link(t)))
        .collect();
    let link = plan(
        "routerboard_base_link_2_4ghz",
        "scorpio_interfaces/RouterboardLink",
    )
    .shuffled_records(&mut rnd, records);

    for entry in [&current, &errors, &resources, &link] {
        session.add_entry(&entry.name, build_entry(entry));
    }
    let mut case = Case::new(CASE);
    case.sessions.push(session);
    case
}

/// `scorpio_interfaces/MachineResources`: four cores, 55 degrees, 4000 MB of RAM used.
fn machine_resources(recv_ns: i64) -> Val {
    let cpu = [10, 20, 30, 40].map(uint).to_vec();
    msg([
        ("timestamp", time_val(recv_ns)),
        ("hostname", text("orin")),
        ("cpu_percent", Val::PrimArray(cpu)),
        ("ram_total", uint(0)),
        ("ram_available", uint(0)),
        ("ram_used", uint(4000)),
        ("network_received_bps", uint(0)),
        ("network_sent_bps", uint(0)),
        ("cpu_temp", float32(55.0)),
        ("disk_total_mb", uint(0)),
        ("disk_used_mb", uint(0)),
        ("disk_available_mb", uint(0)),
    ])
}

/// `scorpio_interfaces/RouterboardLink` of a healthy link at -65 dBm.
fn routerboard_link(recv_ns: i64) -> Val {
    msg([
        ("header", header_val(recv_ns, "")),
        ("ip_address", text("192.0.2.3")),
        ("router_connected", Val::Bool(true)),
        ("link_up", Val::Bool(true)),
        ("interface", text("wlan1")),
        ("mac_address", text("AA:BB:CC:DD:EE:FF")),
        ("signal_dbm", float32(-65.0)),
        ("tx_rate_mbps", float32(100.0)),
        ("rx_rate_mbps", float32(100.0)),
        ("tx_throughput_bps", float(1000.0)),
        ("rx_throughput_bps", float(1000.0)),
    ])
}
