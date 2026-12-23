//! Building blocks shared by the cases and the long session: random numbers, the recorder clock,
//! message templates (values of the types the rover records), the per file field order, and the
//! entry builder that turns records into files plus their expectation.

use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use rand_chacha::ChaCha8Rng;
use rand_chacha::rand_core::{Rng, SeedableRng};
use zstd::zstd_safe::{DCtx, InBuffer, OutBuffer};

use crate::expected::EntryExpected;
use crate::names::case_rng;
use crate::session::{Compression, EntrySpec, entry_bytes};
use crate::val::{FormatVersion, Val};

/// `timer_period` of the recorder: receive times are multiples of it (plus a fixed offset).
pub const TICK_NS: i64 = 100_000_000;
/// One second in ns.
pub const SECOND_NS: i64 = 1_000_000_000;

// ---------------------------------------------------------------------------------------------
// Random numbers
// ---------------------------------------------------------------------------------------------

/// Deterministic random numbers (ChaCha8) with the few helpers the generators need.
pub struct Rnd(ChaCha8Rng);

impl Rnd {
    /// The source of one case, seeded from its name.
    pub fn for_case(case: &str) -> Self {
        Self(case_rng(case))
    }

    /// A source with an explicit seed.
    pub fn seeded(seed: u64) -> Self {
        Self(ChaCha8Rng::seed_from_u64(seed))
    }

    pub fn u64(&mut self) -> u64 {
        self.0.next_u64()
    }

    /// Uniform in `[0, 1)`.
    pub fn unit(&mut self) -> f64 {
        (self.u64() >> 11) as f64 / (1u64 << 53) as f64
    }

    /// Uniform integer in `[lo, hi)`.
    pub fn range(&mut self, lo: i64, hi: i64) -> i64 {
        assert!(hi > lo);
        lo + (self.u64() % (hi - lo) as u64) as i64
    }

    /// Uniform float in `[lo, hi)`.
    pub fn float(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.unit()
    }

    /// Standard normal (Box-Muller).
    pub fn normal(&mut self) -> f64 {
        let u = self.unit().max(1e-12);
        let v = self.unit();
        (-2.0 * u.ln()).sqrt() * (std::f64::consts::TAU * v).cos()
    }

    pub fn chance(&mut self, p: f64) -> bool {
        self.unit() < p
    }

    pub fn bytes(&mut self, n: usize) -> Vec<u8> {
        (0..n).map(|_| (self.u64() >> 24) as u8).collect()
    }
}

/// FNV-1a 64 of a string, for per file seeds.
pub fn fnv(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

// ---------------------------------------------------------------------------------------------
// Clock
// ---------------------------------------------------------------------------------------------

/// Local start time of every generated session: 2026-11-29 10:00:00.
pub fn local_start() -> NaiveDateTime {
    NaiveDate::from_ymd_opt(2026, 11, 29)
        .expect("valid date")
        .and_hms_opt(10, 0, 0)
        .expect("valid time")
}

/// The rover's local time zone of the fixtures is UTC+1 (CET), so 10:00:00 local is 09:00:00 UTC.
pub fn utc_start_s() -> i64 {
    local_to_utc_s(local_start())
}

/// Unix time in seconds of a rover local time (UTC+1, see [`utc_start_s`]).
pub fn local_to_utc_s(local: NaiveDateTime) -> i64 {
    (local - TimeDelta::hours(1)).and_utc().timestamp()
}

/// The time provider of a session: receive times are multiples of [`TICK_NS`] after the start,
/// plus a fixed offset below one tick (the real provider is refreshed by a timer, its phase
/// relative to the second is arbitrary but constant).
#[derive(Clone, Copy, Debug)]
pub struct Clock {
    /// `start_timestamp` of the files: session start plus the offset.
    pub start_ns: i64,
}

impl Clock {
    /// `offset_ns` below one tick; the session starts at [`local_start`].
    pub fn new(offset_ns: i64) -> Self {
        assert!((0..TICK_NS).contains(&offset_ns));
        Self {
            start_ns: utc_start_s() * SECOND_NS + offset_ns,
        }
    }

    /// A clock of a session that starts at the rover local time `local` (not [`local_start`]).
    pub fn at_local(local: NaiveDateTime, offset_ns: i64) -> Self {
        assert!((0..TICK_NS).contains(&offset_ns));
        Self {
            start_ns: local_to_utc_s(local) * SECOND_NS + offset_ns,
        }
    }

    /// A clock with a random offset from the case's source.
    pub fn random(rnd: &mut Rnd) -> Self {
        Self::new(rnd.range(0, TICK_NS))
    }

    /// Receive time `ticks` ticks after the start.
    pub fn at(&self, ticks: i64) -> i64 {
        self.start_ns + ticks * TICK_NS
    }

    /// Receive time `seconds` after the start (rounded to a tick).
    pub fn at_s(&self, seconds: f64) -> i64 {
        self.at((seconds * 10.0).round() as i64)
    }
}

/// Header stamp of a message received at `recv_ns`: 0 to 90 ms earlier.
pub fn stamp_before(rnd: &mut Rnd, recv_ns: i64) -> i64 {
    recv_ns - rnd.range(0, 91) * 1_000_000
}

// ---------------------------------------------------------------------------------------------
// Value helpers and templates
// ---------------------------------------------------------------------------------------------

/// A message value from `(name, value)` pairs.
pub fn msg<const N: usize>(fields: [(&str, Val); N]) -> Val {
    Val::Msg(
        fields
            .into_iter()
            .map(|(name, v)| (name.to_string(), v))
            .collect(),
    )
}

pub fn text(s: &str) -> Val {
    Val::Str(s.to_string())
}

pub fn uint(n: u64) -> Val {
    Val::UInt(n)
}

pub fn float(f: f64) -> Val {
    Val::Float(f)
}

/// A float32 field: the value is rounded to f32 first, as the recorder prints the f32 (v1 to v3
/// print its exact `f64` value like a `Float`, v4 the shortest text of the `f32`).
pub fn float32(f: f64) -> Val {
    Val::Float32(f as f32)
}

/// `builtin_interfaces/Time` of a time in ns.
pub fn time_val(ns: i64) -> Val {
    msg([
        ("sec", Val::Int(ns.div_euclid(SECOND_NS))),
        ("nanosec", uint(ns.rem_euclid(SECOND_NS) as u64)),
    ])
}

/// `std_msgs/Header`.
pub fn header_val(stamp_ns: i64, frame_id: &str) -> Val {
    msg([("stamp", time_val(stamp_ns)), ("frame_id", text(frame_id))])
}

/// A message with the single field `data` (the `std_msgs` primitives).
pub fn data_msg(v: Val) -> Val {
    msg([("data", v)])
}

/// `geometry_msgs/Point`.
pub fn point(x: f64, y: f64, z: f64) -> Val {
    msg([("x", float(x)), ("y", float(y)), ("z", float(z))])
}

/// `geometry_msgs/Quaternion` of a yaw.
pub fn yaw_quaternion(yaw: f64, jitter: f64) -> Val {
    msg([
        ("x", float(jitter)),
        ("y", float(-jitter)),
        ("z", float((yaw / 2.0).sin())),
        ("w", float((yaw / 2.0).cos())),
    ])
}

/// `geometry_msgs/Pose` of the rover after `k` poses (a slow loop around the start).
pub fn pose_val(rnd: &mut Rnd, k: u64) -> Val {
    let angle = k as f64 * 0.05;
    let x = 4.0 * angle.sin() + rnd.normal() * 0.002;
    let y = 4.0 * (1.0 - angle.cos()) + rnd.normal() * 0.002;
    let yaw = angle + std::f64::consts::FRAC_PI_2;
    msg([
        ("position", point(x, y, 0.003 + rnd.normal() * 0.0005)),
        ("orientation", yaw_quaternion(yaw, rnd.normal() * 0.001)),
    ])
}

/// `geometry_msgs/PoseStamped`, frame `map`.
pub fn pose_stamped(rnd: &mut Rnd, stamp_ns: i64, k: u64) -> Val {
    msg([
        ("header", header_val(stamp_ns, "map")),
        ("pose", pose_val(rnd, k)),
    ])
}

/// Joints of `sensor_msgs/JointState` the rover publishes.
pub const JOINTS: [&str; 19] = [
    "wahacz_L_joint",
    "wheel_LF_joint",
    "wheel_LR_joint",
    "wahacz_R_joint",
    "wheel_RF_joint",
    "wheel_RR_joint",
    "mani_base_joint",
    "shoulder_joint",
    "elbow_joint",
    "wrist1_joint",
    "basiakowa_joint",
    "wrist2_joint",
    "gripper_encoder_joint",
    "gripper_encoder_mirror_joint",
    "gripper_finger_joint",
    "gripper_finger_mirror_joint",
    "zed_rotor_joint",
    "oak_horizontal_joint",
    "oak_vertical_joint",
];

/// `sensor_msgs/JointState` with 19 joints.
pub fn joint_states(rnd: &mut Rnd, stamp_ns: i64, k: u64) -> Val {
    let phase = k as f64 * 0.01;
    let position: Vec<Val> = (0..JOINTS.len())
        .map(|i| {
            let wheel = (4..6).contains(&i) || i == 1 || i == 2;
            let base = if wheel { phase * 3.0 } else { 0.0 };
            float(base + (i as f64) * 0.003 + rnd.normal() * 0.0002)
        })
        .collect();
    let velocity: Vec<Val> = (0..JOINTS.len())
        .map(|i| float(if i < 6 { 0.0 } else { rnd.normal() * 0.05 }))
        .collect();
    let effort: Vec<Val> = (0..JOINTS.len())
        .map(|i| float(if i < 6 { 0.0 } else { rnd.normal() * 0.01 }))
        .collect();
    msg([
        ("header", header_val(stamp_ns, "")),
        ("name", Val::Array(JOINTS.iter().map(|n| text(n)).collect())),
        ("position", Val::PrimArray(position)),
        ("velocity", Val::PrimArray(velocity)),
        ("effort", Val::PrimArray(effort)),
    ])
}

/// Devices of `CbHeartbeatStatusArray` (name, type, CAN id).
const CAN_DEVICES: [(&str, &str, u64); 7] = [
    ("drive_wheel_1", "vesc", 1),
    ("drive_wheel_2", "vesc", 2),
    ("drive_wheel_3", "vesc", 3),
    ("drive_wheel_4", "vesc", 4),
    ("signaller", "can_board", 48),
    ("mast", "can_board", 49),
    ("science", "can_board", 50),
];

/// `scorpio_interfaces/CbHeartbeatStatusArray` with 7 devices.
pub fn can_status(rnd: &mut Rnd, k: u64) -> Val {
    let devices = CAN_DEVICES
        .iter()
        .map(|(name, kind, id)| {
            msg([
                ("any_heartbeat_received", Val::Bool(true)),
                ("restart_counter", uint(0)),
                ("time_from_last_restart", float32(10_000.0 + k as f64 * 3.0)),
                (
                    "time_from_last_heartbeat",
                    float32(rnd.float(0.0005, 0.0015)),
                ),
                ("device_name", text(name)),
                ("device_type", text(kind)),
                ("can_id", uint(*id)),
            ])
        })
        .collect();
    msg([("data", Val::Array(devices))])
}

/// `scorpio_interfaces/MachineResources`.
pub fn machine_resources(rnd: &mut Rnd, stamp_ns: i64, k: u64) -> Val {
    let cpu = (0..12)
        .map(|_| uint(rnd.range(2, 60) as u64))
        .collect::<Vec<_>>();
    msg([
        ("timestamp", time_val(stamp_ns)),
        ("hostname", text("jetson")),
        ("cpu_percent", Val::PrimArray(cpu)),
        ("ram_total", uint(30_990)),
        ("ram_available", uint(rnd.range(20_000, 24_000) as u64)),
        ("ram_used", uint(rnd.range(5_000, 8_000) as u64)),
        (
            "network_received_bps",
            uint(rnd.range(1_000, 900_000) as u64),
        ),
        ("network_sent_bps", uint(rnd.range(1_000, 400_000) as u64)),
        ("cpu_temp", float32(rnd.float(38.0, 55.0))),
        ("disk_total_mb", uint(1_906_000)),
        ("disk_used_mb", uint(210_000 + k * 3)),
        ("disk_available_mb", uint(1_696_000 - k * 3)),
    ])
}

/// `scorpio_interfaces/RouterboardLink`.
pub fn routerboard_link(rnd: &mut Rnd, stamp_ns: i64, _k: u64) -> Val {
    msg([
        ("header", header_val(stamp_ns, "")),
        ("ip_address", text("192.0.2.2")),
        ("router_connected", Val::Bool(true)),
        ("link_up", Val::Bool(true)),
        ("interface", text("wlan1")),
        ("mac_address", text("D4:CA:6D:12:34:56")),
        ("signal_dbm", float32(rnd.float(-62.0, -48.0))),
        ("tx_rate_mbps", float32(rnd.float(200.0, 433.0))),
        ("rx_rate_mbps", float32(rnd.float(200.0, 433.0))),
        ("tx_throughput_bps", float(rnd.float(1e4, 5e6))),
        ("rx_throughput_bps", float(rnd.float(1e4, 5e6))),
    ])
}

/// A message with one `state` field (`AutonomyManagerState`).
pub fn state_msg(state: u64) -> Val {
    msg([("state", uint(state))])
}

/// A message with a `stamp` and a `state` (`AutonomyPathPlannerState`, `FollowerState`, ...).
pub fn stamped_state_msg(stamp_ns: i64, state: u64) -> Val {
    msg([("stamp", time_val(stamp_ns)), ("state", uint(state))])
}

// ---------------------------------------------------------------------------------------------
// Field order
// ---------------------------------------------------------------------------------------------

/// Reorders the fields of every message of `value` by a hash of `seed` and the path of the
/// message, as the recorder's `std::unordered_map` does: the order looks random, it is the same
/// for every record of one file (same seed) and differs between files. Array elements share the
/// order of their array.
pub fn shuffled(value: Val, seed: u64) -> Val {
    shuffle_at(value, seed, 0)
}

fn mix(mut x: u64) -> u64 {
    x ^= x >> 33;
    x = x.wrapping_mul(0xff51_afd7_ed55_8ccd);
    x ^= x >> 33;
    x = x.wrapping_mul(0xc4ce_b9fe_1a85_ec53);
    x ^ (x >> 33)
}

fn shuffle_at(value: Val, seed: u64, path: u64) -> Val {
    match value {
        Val::Msg(fields) => {
            let mut keyed: Vec<(u64, u64, String, Val)> = fields
                .into_iter()
                .map(|(name, v)| {
                    let child = mix(path ^ fnv(&name));
                    (mix(seed ^ child), child, name, v)
                })
                .collect();
            keyed.sort_by_key(|(order, _, name, _)| (*order, name.clone()));
            Val::Msg(
                keyed
                    .into_iter()
                    .map(|(_, child, name, v)| (name, shuffle_at(v, seed, child)))
                    .collect(),
            )
        }
        Val::Array(items) => Val::Array(
            items
                .into_iter()
                .map(|v| shuffle_at(v, seed, path))
                .collect(),
        ),
        other => other,
    }
}

// ---------------------------------------------------------------------------------------------
// Decoding of zstd for the expectations
// ---------------------------------------------------------------------------------------------

/// What a tolerant streaming decoder returns for `data` (frames may be concatenated) and whether
/// the stream ended early (an unterminated frame, or damaged data).
pub fn decode_tolerant(data: &[u8]) -> (Vec<u8>, bool) {
    let mut context = DCtx::create();
    let mut out = Vec::new();
    let mut input = InBuffer::around(data);
    let mut buffer = vec![0u8; DCtx::out_size()];
    let mut hint = 0usize;
    while input.pos() < data.len() {
        loop {
            let mut output = OutBuffer::around(&mut buffer[..]);
            match context.decompress_stream(&mut output, &mut input) {
                Ok(h) => hint = h,
                Err(_) => {
                    let written = output.pos();
                    out.extend_from_slice(&buffer[..written]);
                    return (out, true);
                }
            }
            let written = output.pos();
            out.extend_from_slice(&buffer[..written]);
            // A full output buffer may hide more pending output; otherwise read more input.
            if written < buffer.len() {
                break;
            }
        }
    }
    (out, hint != 0)
}

// ---------------------------------------------------------------------------------------------
// Entry builder
// ---------------------------------------------------------------------------------------------

/// What `build` needs to write one entry (one file pair) and describe it.
pub struct EntryPlan {
    pub name: String,
    pub version: FormatVersion,
    /// Full ROS type, for example `geometry_msgs/PoseStamped`.
    pub full_type: String,
    pub compression: Compression,
    pub last_only: bool,
    pub start_ns: i64,
    /// `(recv_ns, message)` in write order.
    pub records: Vec<(i64, Val)>,
    /// zstd: the frame is ended (the node stopped cleanly).
    pub clean_end: bool,
}

impl EntryPlan {
    /// A plain entry with the defaults of a normal recording.
    pub fn new(name: &str, version: FormatVersion, full_type: &str, start_ns: i64) -> Self {
        Self {
            name: name.to_string(),
            version,
            full_type: full_type.to_string(),
            compression: Compression::Plain,
            last_only: false,
            start_ns,
            records: Vec::new(),
            clean_end: true,
        }
    }

    /// Sets the records as they are (their field order is already decided).
    pub fn records(mut self, records: Vec<(i64, Val)>) -> Self {
        self.records = records;
        self
    }

    /// Sets the records with one field order for the whole file, drawn from `rnd` (the order of
    /// the recorder's hash map is random per file and the same for every record).
    pub fn shuffled_records(mut self, rnd: &mut Rnd, records: Vec<(i64, Val)>) -> Self {
        let seed = rnd.u64();
        self.records = records
            .into_iter()
            .map(|(t, v)| (t, shuffled(v, seed)))
            .collect();
        self
    }

    pub fn zstd(mut self, level: i32) -> Self {
        self.compression = Compression::Zstd { level };
        self
    }

    pub fn spec(&self) -> EntrySpec {
        EntrySpec {
            name: self.name.clone(),
            version: self.version,
            type_name: (self.version != FormatVersion::V1).then(|| short_type(&self.full_type)),
            start_ns: self.start_ns,
            compression: self.compression,
            last_only: self.last_only,
        }
    }
}

/// The files of one entry and what must be found in them.
pub struct Built {
    /// `(path, bytes)` of the main file and its backup twin.
    pub files: Vec<(String, Vec<u8>)>,
    pub expected: EntryExpected,
}

/// `PoseStamped` from `geometry_msgs/PoseStamped` or `geometry_msgs/msg/PoseStamped`.
pub fn short_type(full_type: &str) -> String {
    full_type
        .rsplit('/')
        .next()
        .unwrap_or(full_type)
        .to_string()
}

/// The file format of an entry: header only v2 and v3 count as v3 (v4 has its marker).
pub fn format_name(version: FormatVersion, has_records: bool) -> &'static str {
    match (version, has_records) {
        (FormatVersion::V1, _) => "rdm-yaml-v1",
        (FormatVersion::V4, _) => "rdm-yaml-v4",
        (FormatVersion::V2, true) => "rdm-yaml-v2",
        _ => "rdm-yaml-v3",
    }
}

/// Writes both files of the entry as the recorder would and derives the expectation of a clean
/// read: every record complete, kept, no warning (a zstd entry whose frame is not ended reports a
/// truncated stream). Cases that cut or change the files adjust the result.
pub fn build_entry(plan: &EntryPlan) -> Built {
    let spec = plan.spec();
    let bytes = entry_bytes(&spec, &plan.records, plan.clean_end);
    let main = spec.file_name();
    let backup = spec.backup_file_name();
    let mut files = vec![
        (main.clone(), bytes.clone()),
        (backup.clone(), bytes.clone()),
    ];
    files.sort();
    let count = plan.records.len() as u64;
    let last_only_kept = if plan.last_only { count.min(1) } else { count };
    let (decoded_bytes, truncated_stream) = match plan.compression {
        Compression::Plain => (None, false),
        Compression::Zstd { .. } => {
            let (decoded, truncated) = decode_tolerant(&bytes);
            (Some(decoded.len() as u64), truncated)
        }
    };
    let kept: &[(i64, Val)] = if plan.last_only {
        &plan.records[plan.records.len().saturating_sub(1)..]
    } else {
        &plan.records
    };
    let expected = EntryExpected {
        files: files.iter().map(|(p, _)| p.clone()).collect(),
        picked: main,
        picked_role: "main".to_string(),
        pick_reason: "main".to_string(),
        format: Some(format_name(plan.version, last_only_kept > 0).to_string()),
        type_name: spec.type_name.clone(),
        full_type: Some(plan.full_type.clone()),
        start_ns: Some(plan.start_ns),
        records_written: last_only_kept,
        records_read: last_only_kept,
        records_kept: last_only_kept,
        cut_tail: false,
        truncated_stream,
        unreadable: None,
        decoded_bytes,
        first_recv_ns: kept.first().map(|(t, _)| *t),
        last_recv_ns: kept.last().map(|(t, _)| *t),
        payload_sha256: None,
        expected_timing: None,
    };
    Built { files, expected }
}

/// Replaces the bytes of a file of `built` (both twins when `both`), keeping the rest.
pub fn set_file(built: &mut Built, path: &str, bytes: Vec<u8>) {
    let slot = built
        .files
        .iter_mut()
        .find(|(p, _)| p == path)
        .unwrap_or_else(|| panic!("no file {path}"));
    slot.1 = bytes;
}

/// Removes a file of `built` and from the expectation's list.
pub fn remove_file(built: &mut Built, path: &str) {
    built.files.retain(|(p, _)| p != path);
    built.expected.files.retain(|p| p != path);
}

/// Receive times of a periodic entry: every `period_s` seconds from `first_s` for `duration_s`.
pub fn periodic_times(clock: &Clock, first_s: f64, period_s: f64, duration_s: f64) -> Vec<i64> {
    let mut times = Vec::new();
    let mut i = 0u64;
    loop {
        let s = first_s + i as f64 * period_s;
        if s > duration_s + 1e-9 {
            break;
        }
        times.push(clock.at_s(s));
        i += 1;
    }
    times
}

/// Records of a periodic entry from a value function `(rnd, recv_ns, k)`.
pub fn periodic_records(
    rnd: &mut Rnd,
    times: &[i64],
    mut value: impl FnMut(&mut Rnd, i64, u64) -> Val,
) -> Vec<(i64, Val)> {
    times
        .iter()
        .enumerate()
        .map(|(k, &t)| (t, value(rnd, t, k as u64)))
        .collect()
}

// ---------------------------------------------------------------------------------------------
// The standard entries of the basic cases
// ---------------------------------------------------------------------------------------------

/// Name of the session of a case with a single session: index 0 at [`local_start`].
pub fn session_zero(style: crate::names::NameStyle) -> String {
    crate::names::session_name(0, local_start(), style)
}

/// One of the standard entries of the basic cases, recorded for `duration_s` seconds in the
/// format `version`:
///
/// | Name | Type | Records |
/// |---|---|---|
/// | `robot_pose` | PoseStamped | 1 Hz |
/// | `joint_states` | JointState, 19 joints | 2 Hz |
/// | `rover_can_driver_devices_status` | CbHeartbeatStatusArray, 7 devices | every 3 s |
/// | `errors_counter` | UInt16 | 4 changes |
/// | `autonomy_manager_state` | AutonomyManagerState | 3 changes |
/// | `birds_eye_enabled` | Bool | none, header only |
/// | `machine_resources` | MachineResources | every 3 s |
/// | `routerboard_base_link_2_4ghz` | RouterboardLink | every 3 s |
/// | `path_planner_state` | AutonomyPathPlannerState | exactly 1 |
pub fn standard_entry(
    name: &str,
    version: FormatVersion,
    rnd: &mut Rnd,
    clock: &Clock,
    duration_s: f64,
) -> Built {
    let start = clock.start_ns;
    let plan = |full_type: &str| EntryPlan::new(name, version, full_type, start);
    let periodic = |period: f64| periodic_times(clock, period, period, duration_s);
    let plan = match name {
        "robot_pose" => {
            let times = periodic(1.0);
            let records = periodic_records(rnd, &times, |r, t, k| {
                let stamp = stamp_before(r, t);
                pose_stamped(r, stamp, k)
            });
            plan("geometry_msgs/PoseStamped").shuffled_records(rnd, records)
        }
        "joint_states" => {
            let times = periodic(0.5);
            let records = periodic_records(rnd, &times, |r, t, k| {
                let stamp = stamp_before(r, t);
                joint_states(r, stamp, k)
            });
            plan("sensor_msgs/JointState").shuffled_records(rnd, records)
        }
        "rover_can_driver_devices_status" => {
            let times = periodic(3.0);
            let records = periodic_records(rnd, &times, |r, _, k| can_status(r, k));
            plan("scorpio_interfaces/CbHeartbeatStatusArray").shuffled_records(rnd, records)
        }
        "errors_counter" => {
            let records = [(0.1, 0), (12.3, 1), (31.0, 2), (44.7, 3)]
                .into_iter()
                .map(|(s, v)| (clock.at_s(s), data_msg(uint(v))))
                .collect();
            plan("std_msgs/UInt16").records(records)
        }
        "autonomy_manager_state" => {
            let records = [(0.1, 0), (20.0, 1), (47.5, 4)]
                .into_iter()
                .map(|(s, v)| (clock.at_s(s), state_msg(v)))
                .collect();
            plan("scorpio_interfaces/AutonomyManagerState").records(records)
        }
        "birds_eye_enabled" => plan("std_msgs/Bool"),
        "machine_resources" => {
            let times = periodic(3.0);
            let records = periodic_records(rnd, &times, |r, t, k| {
                let stamp = stamp_before(r, t);
                machine_resources(r, stamp, k)
            });
            plan("scorpio_interfaces/MachineResources").shuffled_records(rnd, records)
        }
        "routerboard_base_link_2_4ghz" => {
            let times = periodic(3.0);
            let records = periodic_records(rnd, &times, |r, t, k| {
                let stamp = stamp_before(r, t);
                routerboard_link(r, stamp, k)
            });
            plan("scorpio_interfaces/RouterboardLink").shuffled_records(rnd, records)
        }
        "path_planner_state" => {
            let t = clock.at_s(0.1);
            let records = vec![(t, stamped_state_msg(t - 40_000_000, 0))];
            plan("scorpio_interfaces/AutonomyPathPlannerState").shuffled_records(rnd, records)
        }
        other => panic!("no standard entry {other}"),
    };
    build_entry(&plan)
}

/// The case of one session with the standard entries in one format version: `v1_basic`,
/// `v2_basic` and, with `extras`, `v3_basic` (adds `machine_resources`,
/// `routerboard_base_link_2_4ghz` and `path_planner_state`).
pub fn basic_case(
    case: &str,
    version: FormatVersion,
    extras: bool,
    style: crate::names::NameStyle,
) -> crate::expected::Case {
    let mut rnd = Rnd::for_case(case);
    let clock = Clock::random(&mut rnd);
    let mut names = vec![
        "robot_pose",
        "joint_states",
        "rover_can_driver_devices_status",
        "errors_counter",
        "autonomy_manager_state",
        "birds_eye_enabled",
    ];
    if extras {
        names.extend([
            "machine_resources",
            "routerboard_base_link_2_4ghz",
            "path_planner_state",
        ]);
    }
    let mut session = crate::expected::Session::dir(&session_zero(style));
    for name in names {
        let built = standard_entry(name, version, &mut rnd, &clock, 60.0);
        session.add_entry(name, built);
    }
    let mut out = crate::expected::Case::new(case);
    out.sessions.push(session);
    out
}

/// `r3v_interfaces/VoxelMapUpdate` (format v3: `data` is a flow list of decimal bytes).
pub fn voxel_update(
    stamp_ns: i64,
    session: u64,
    sequence: u64,
    kind: u64,
    compression: u64,
    data: &[u8],
) -> Val {
    voxel_update_at(stamp_ns, session, sequence, kind, compression, 0.02, data)
}

/// [`voxel_update`] of a map with voxels of `resolution` meters.
pub fn voxel_update_at(
    stamp_ns: i64,
    session: u64,
    sequence: u64,
    kind: u64,
    compression: u64,
    resolution: f64,
    data: &[u8],
) -> Val {
    msg([
        ("header", header_val(stamp_ns, "map")),
        ("session", uint(session)),
        ("sequence", uint(sequence)),
        ("kind", uint(kind)),
        ("compression", uint(compression)),
        ("resolution", float(resolution)),
        (
            "data",
            Val::PrimArray(data.iter().map(|&b| uint(u64::from(b))).collect()),
        ),
    ])
}
