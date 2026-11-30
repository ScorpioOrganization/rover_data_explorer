//! The long synthetic session (`rde-fixtures long-session`): hours of recording with the entries
//! of the rover config, for ingest and query performance tests. It is written outside the repo
//! (or to `.rde_cache/bench-data/`) and never committed.
//!
//! The entries, their periods and their sizes come from `models/rover.toml` (documented there).
//! Values are plausible, not real: M0.10 calibrates the numbers against the real recordings.

use std::collections::BTreeMap;
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::emit::{header, record};
use crate::entries::{
    Clock, Rnd, can_status, data_msg, float, float32, fnv, header_val, joint_states, local_start,
    machine_resources, msg, point, pose_stamped, pose_val, routerboard_link, short_type,
    stamp_before, stamped_state_msg, state_msg, time_val, uint,
};
use crate::names::{NameStyle, session_name};
use crate::val::{FormatVersion, Val};
use crate::zst::zstd_frames;

/// The model of the recorder config.
const MODEL: &str = include_str!("../models/rover.toml");

/// Format version of the long session.
const VERSION: FormatVersion = FormatVersion::V3;

#[derive(Deserialize)]
struct Model {
    entry: Vec<ModelEntry>,
}

/// One `[[entry]]` of `models/rover.toml`, see the comments there.
#[derive(Clone, Debug, Deserialize)]
pub struct ModelEntry {
    pub name: String,
    #[serde(rename = "type")]
    pub full_type: String,
    pub template: String,
    pub period_s: f64,
    pub changes_per_hour: f64,
    pub compress: i32,
    #[serde(default)]
    pub last_only: bool,
    pub record_bytes: f64,
}

/// The entries of the model, in the order of the recorder config.
pub fn model() -> Vec<ModelEntry> {
    toml::from_str::<Model>(MODEL)
        .expect("models/rover.toml is valid")
        .entry
}

impl ModelEntry {
    /// Number of records this entry has in a session of `hours` (periodic entries: every period;
    /// on change entries: the rate, at least one record when the rate is not zero).
    pub fn record_count(&self, hours: f64) -> u64 {
        if self.template == "none" || self.last_only {
            return 0;
        }
        let seconds = hours * 3600.0;
        if self.period_s > 0.0 {
            (seconds / self.period_s).floor() as u64
        } else if self.changes_per_hour > 0.0 {
            ((self.changes_per_hour * hours).round() as u64).max(1)
        } else {
            0
        }
    }
}

/// Bytes the model predicts for the plain files of a session of `hours`: per entry the records
/// times `record_bytes` plus the header, for the main file and its backup twin.
pub fn predicted_bytes(hours: f64) -> u64 {
    model()
        .iter()
        .map(|e| {
            let head = header(
                VERSION,
                1_786_186_681_595_298_174,
                Some(&short_type(&e.full_type)),
            )
            .len() as f64;
            let one = head + e.record_count(hours) as f64 * e.record_bytes;
            (2.0 * one).round() as u64
        })
        .sum()
}

/// The random source of an entry (one per entry, so the values of an entry do not depend on the
/// others) and the receive ticks drawn from it. `write_long_session` and
/// `long_session_written_counts` both use this, so the counts are the written records.
fn entry_ticks(entry: &ModelEntry, hours: f64, seed: u64) -> (Rnd, Vec<i64>) {
    let mut rnd = Rnd::seeded(seed ^ fnv(&entry.name));
    let ticks = tick_times(entry, hours, &mut rnd);
    (rnd, ticks)
}

/// Records `write_long_session(_, hours, seed, ..)` writes per entry, by entry name. Unlike
/// `ModelEntry::record_count` (a prediction from the rates) this is exact: periodic entries lose
/// the records that fall after the end, on change entries lose duplicate ticks.
pub fn long_session_written_counts(hours: f64, seed: u64) -> BTreeMap<String, u64> {
    model()
        .into_iter()
        .map(|entry| {
            let (_, ticks) = entry_ticks(&entry, hours, seed);
            (entry.name, ticks.len() as u64)
        })
        .collect()
}

/// Receive times (ticks after the start) of an entry in a session of `hours`.
fn tick_times(entry: &ModelEntry, hours: f64, rnd: &mut Rnd) -> Vec<i64> {
    let total_ticks = (hours * 3600.0 * 10.0) as i64;
    let count = entry.record_count(hours);
    if entry.period_s > 0.0 {
        // every period with a little jitter, read at the next tick, never twice in one tick
        let jitter = (entry.period_s * 0.1).min(0.03);
        let phase = rnd.float(0.0, entry.period_s.min(1.0));
        let mut ticks = Vec::with_capacity(count as usize);
        let mut last = 0i64;
        for i in 0..count {
            let at = phase + (i + 1) as f64 * entry.period_s + rnd.normal() * jitter;
            let tick = ((at * 10.0).ceil() as i64).max(last + 1).max(1);
            if tick > total_ticks {
                break;
            }
            ticks.push(tick);
            last = tick;
        }
        ticks
    } else {
        let mut ticks: Vec<i64> = (0..count)
            .map(|_| rnd.range(1, total_ticks.max(2)))
            .collect();
        ticks.sort_unstable();
        ticks.dedup();
        ticks
    }
}

/// The value of record `k` of an entry received at `recv_ns`.
fn make_value(template: &str, rnd: &mut Rnd, recv_ns: i64, k: u64) -> Val {
    let stamp = stamp_before(rnd, recv_ns);
    match template {
        "bool" => data_msg(Val::Bool(k.is_multiple_of(2))),
        "bool_const" => data_msg(Val::Bool(false)),
        "uint16" => data_msg(uint(k)),
        "uint64" => data_msg(uint(k)),
        "int32" => data_msg(Val::Int(rnd.range(-300, 300))),
        "float32" => data_msg(float32(
            25.0 + 5.0 * (k as f64 * 0.01).sin() + rnd.normal() * 0.3,
        )),
        "float64" => data_msg(float(24.0 + rnd.normal() * 0.05)),
        "state" => state_msg(k % 5),
        "stamped_state" => stamped_state_msg(stamp, k % 5),
        "instruction_list" => msg([
            ("stamp", time_val(stamp)),
            (
                "instructions",
                Val::Array(
                    (0..2)
                        .map(|i| {
                            msg([
                                ("instruction", uint(i)),
                                ("parameters", Val::PrimArray(vec![uint(1), uint(2)])),
                            ])
                        })
                        .collect(),
                ),
            ),
        ]),
        "uint16_multi_array" => msg([
            (
                "layout",
                msg([("dim", Val::Array(Vec::new())), ("data_offset", uint(0))]),
            ),
            (
                "data",
                Val::PrimArray((0..4).map(|_| uint(k % 2)).collect()),
            ),
        ]),
        "pose" => pose_val(rnd, k),
        "pose_stamped" => pose_stamped(rnd, stamp, k),
        "goal_and_look" => msg([
            (
                "goal",
                point(rnd.float(-20.0, 20.0), rnd.float(-20.0, 20.0), 0.0),
            ),
            (
                "look_at",
                point(rnd.float(-20.0, 20.0), rnd.float(-20.0, 20.0), 0.0),
            ),
        ]),
        "empty" => msg([("structure_needs_at_least_one_member", uint(0))]),
        "path" => msg([
            ("header", header_val(stamp, "map")),
            (
                "poses",
                Val::Array(
                    (0..12)
                        .map(|i| {
                            msg([
                                ("header", header_val(stamp, "map")),
                                ("pose", pose_val(rnd, k * 12 + i)),
                            ])
                        })
                        .collect(),
                ),
            ),
        ]),
        "time" => time_val(recv_ns),
        "joint_states" => joint_states(rnd, stamp, k),
        "can_status" => can_status(rnd, k),
        "machine_resources" => machine_resources(rnd, stamp, k),
        "routerboard_link" => routerboard_link(rnd, stamp, k),
        other => panic!("rover.toml: unknown template {other}"),
    }
}

/// Writes one session of `hours` of recording into the data dir `root` and returns the session
/// directory. The result depends only on the arguments; a session of the same name that already
/// exists in `root` is removed first. With `compress` the entries with a
/// `compress` level in the model become `.yaml.zst` files.
pub fn write_long_session(
    root: &Path,
    hours: f64,
    seed: u64,
    style: NameStyle,
    compress: bool,
) -> io::Result<PathBuf> {
    let session = root.join(session_name(0, local_start(), style));
    // The session name is fixed: a rerun replaces the previous session, so no file of an earlier
    // run (other hours, seed or compression) stays behind.
    if session.exists() {
        std::fs::remove_dir_all(&session)?;
    }
    std::fs::create_dir_all(&session)?;
    let clock = Clock::random(&mut Rnd::seeded(seed));
    for entry in model() {
        let (mut rnd, ticks) = entry_ticks(&entry, hours, seed);
        let head = header(VERSION, clock.start_ns, Some(&short_type(&entry.full_type)));
        let seed_order = rnd.u64();
        let texts = ticks.iter().enumerate().map(|(k, &tick)| {
            let recv_ns = clock.at(tick);
            let value = make_value(&entry.template, &mut rnd, recv_ns, k as u64);
            record(
                VERSION,
                recv_ns,
                &crate::entries::shuffled(value, seed_order),
            )
        });
        let zst = compress && entry.compress > 0;
        let extension = if zst { ".yaml.zst" } else { ".yaml" };
        let main = session.join(format!("{}{extension}", entry.name));
        let backup = session.join(format!("{}.backup{extension}", entry.name));
        if zst {
            let mut chunks = vec![head];
            chunks.extend(texts);
            let slices: Vec<&[u8]> = chunks.iter().map(String::as_bytes).collect();
            let bytes = if entry.last_only {
                crate::zst::zstd_standalone_frame(chunks.concat().as_bytes(), entry.compress)
            } else {
                zstd_frames(&slices, entry.compress, true)
            };
            std::fs::write(main, &bytes)?;
            std::fs::write(backup, &bytes)?;
        } else {
            let mut a = BufWriter::new(std::fs::File::create(main)?);
            let mut b = BufWriter::new(std::fs::File::create(backup)?);
            a.write_all(head.as_bytes())?;
            b.write_all(head.as_bytes())?;
            for text in texts {
                a.write_all(text.as_bytes())?;
                b.write_all(text.as_bytes())?;
            }
            a.flush()?;
            b.flush()?;
        }
    }
    Ok(session)
}

/// `rde-fixtures long-session --hours <h> --seed <n> --out <dir> [--compress] [--names ...]`:
/// writes one session of `hours` of recording into the data dir `out`.
pub fn run_long_session(
    out: &Path,
    hours: f64,
    seed: u64,
    style: NameStyle,
    compress: bool,
) -> anyhow::Result<()> {
    anyhow::ensure!(hours > 0.0 && hours.is_finite(), "--hours must be positive");
    let session = write_long_session(out, hours, seed, style, compress)?;
    println!("{}", session.display());
    Ok(())
}

/// Average bytes of one record of every entry of a generated session (for calibrating
/// `record_bytes` in `models/rover.toml`): `(name, bytes per record)` of entries with records.
pub fn measure_record_bytes(root: &Path, hours: f64, seed: u64) -> io::Result<Vec<(String, f64)>> {
    let session = write_long_session(root, hours, seed, NameStyle::Underscore, false)?;
    let counts = long_session_written_counts(hours, seed);
    let mut out = Vec::new();
    for entry in model() {
        let count = counts[&entry.name];
        if count == 0 {
            continue;
        }
        let size = std::fs::metadata(session.join(format!("{}.yaml", entry.name)))?.len();
        let head = header(
            VERSION,
            1_786_186_681_595_298_174,
            Some(&short_type(&entry.full_type)),
        )
        .len() as u64;
        out.push((entry.name, (size - head) as f64 / count as f64));
    }
    Ok(out)
}
