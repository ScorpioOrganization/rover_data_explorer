//! The session manifest in the ingest (M4.9): types, timing hints, recorder facts and the cut
//! check of format v4 against the type.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use rde_fixtures::{
    Compression, EntrySpec, FormatVersion, ManifestEntrySpec, ManifestSpec, Val, manifest_text,
    write_entry,
};
use rde_formats::{Value, open_source};
use rde_ingest::{
    CacheDir, EntryStats, INGEST_VERSION, IngestEvent, IngestOptions, IngestReport, Meta,
    ProgressSink, RecorderMeta, SessionCache, SessionKey, StatsResult, TimingConfig, ingest,
};
use rde_model::{SessionSchema, TimingClass, TopicInfo, TopicNote};
use rde_schema::{Registry, ResolvedBy, Semantics, TimingRule};

const S1: &str = "00000000000000000001_2026-11-29_10_00_00";
const S2: &str = "00000000000000000002_2026-11-29_10_00_00.tar.xz";
const S: i64 = 1_000_000_000;
const T0: i64 = 1_796_000_000 * S;

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn case(name: &str) -> PathBuf {
    repo().join("fixtures/generated").join(name)
}

fn cfg() -> TimingConfig {
    TimingConfig {
        periodic_hold_factor: 2.5,
        on_change_cv: 1.0,
        outlier_factor: 10.0,
    }
}

struct NoProgress;

impl ProgressSink for NoProgress {
    fn event(&self, _key: &SessionKey, _event: IngestEvent) {}
}

struct Ingested {
    _tmp: tempfile::TempDir,
    session: SessionCache,
    report: IngestReport,
}

fn run(path: &Path) -> Ingested {
    let options = IngestOptions {
        memory_budget_mib: 512,
        threads: 2,
        timing: cfg(),
        voxels: rde_ingest::VoxelConfig::default(),
        registry: Arc::new(Registry::load(&repo().join("schemas/msgs")).unwrap()),
        semantics: Arc::new(Semantics::load(&repo().join("schemas/semantics")).unwrap()),
    };
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let source = open_source(path).unwrap();
    let report = ingest(source.as_ref(), &cache, &options, &NoProgress).unwrap();
    let session = cache.session(&report.session_key);
    Ingested {
        _tmp: tmp,
        session,
        report,
    }
}

impl Ingested {
    fn schema(&self) -> SessionSchema {
        serde_json::from_slice(&std::fs::read(self.session.schema_path()).unwrap()).unwrap()
    }

    fn meta(&self) -> Meta {
        serde_json::from_slice(&std::fs::read(self.session.meta_path()).unwrap()).unwrap()
    }

    fn topic(&self, entry: &str) -> TopicInfo {
        let topic = self.schema().topics.into_iter().find(|t| t.entry == entry);
        topic.unwrap_or_else(|| panic!("no topic {entry}"))
    }

    fn codes(&self, entry: &str) -> Vec<String> {
        let report = self.report.entries.iter().find(|e| e.entry == entry);
        let warnings = &report
            .unwrap_or_else(|| panic!("no report {entry}"))
            .warnings;
        warnings.iter().map(|w| w.code.clone()).collect()
    }
}

fn note<'a>(topic: &'a TopicInfo, code: &str) -> Option<&'a TopicNote> {
    topic.notes.iter().find(|n| n.code == code)
}

// ------------------------------------------------------------------ sessions made by a test

fn msg(fields: &[(&str, Val)]) -> Val {
    Val::Msg(
        fields
            .iter()
            .map(|(name, v)| ((*name).to_string(), v.clone()))
            .collect(),
    )
}

/// A `PoseStamped`, its last lines (`w` of the orientation) left out when `cut`.
fn pose(t: i64, cut: bool) -> Val {
    let f = Val::Float;
    let stamp = msg(&[
        ("sec", Val::Int(t / S)),
        ("nanosec", Val::UInt((t % S) as u64)),
    ]);
    let mut orientation = vec![("x", f(0.0)), ("y", f(0.0)), ("z", f(0.0))];
    if !cut {
        orientation.push(("w", f(1.0)));
    }
    msg(&[
        (
            "header",
            msg(&[("stamp", stamp), ("frame_id", Val::Str("map".into()))]),
        ),
        (
            "pose",
            msg(&[
                (
                    "position",
                    msg(&[("x", f(t as f64)), ("y", f(0.5)), ("z", f(0.0))]),
                ),
                ("orientation", msg(&orientation)),
            ]),
        ),
    ])
}

fn write(dir: &Path, name: &str, ty: &str, version: FormatVersion, records: &[(i64, Val)]) {
    let spec = EntrySpec {
        name: name.to_string(),
        version,
        type_name: Some(ty.to_string()),
        start_ns: T0,
        compression: Compression::Plain,
        last_only: false,
    };
    write_entry(dir, &spec, records, true).unwrap();
}

fn entry(name: &str, full_type: &str) -> ManifestEntrySpec {
    ManifestEntrySpec {
        name: name.to_string(),
        topic: format!("/{name}"),
        full_type: full_type.to_string(),
        queue_size: 1,
        reliable: true,
        transient_local: false,
        filter_period_s: None,
        last_message_only: false,
        compress: 0,
        sync_request_topic: String::new(),
    }
}

fn write_manifest(dir: &Path, entries: Vec<ManifestEntrySpec>) {
    let spec = ManifestSpec {
        format_version: 4,
        recorder_revision: "8a12e26".to_string(),
        rover_hostname: "rover".to_string(),
        start_time_utc: "2026-11-29T09:00:00.000Z".to_string(),
        timezone: "Europe/Warsaw".to_string(),
        utc_offset_s: 3600,
        timer_period_s: 0.1,
        entries,
    };
    std::fs::write(dir.join("manifest.yaml"), manifest_text(&spec)).unwrap();
}

/// A session dir with a name the recorder gives.
fn session_dir(tmp: &tempfile::TempDir) -> PathBuf {
    let dir = tmp.path().join(S1);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

// ------------------------------------------------------------------ the generated cases

#[test]
fn manifest_yaml_is_not_ingested_as_an_entry() {
    let out = run(&case("rdm_v4_manifest").join(S1));
    let names: Vec<String> = out.schema().topics.into_iter().map(|t| t.entry).collect();
    assert_eq!(names, ["joint_states", "robot_pose", "subsystems_status"]);
    let reports: Vec<&str> = out
        .report
        .entries
        .iter()
        .map(|e| e.entry.as_str())
        .collect();
    assert_eq!(reports, names);
}

#[test]
fn manifest_after_entries_in_archive() {
    let dir = run(&case("rdm_v4_manifest").join(S1));
    let archive = run(&case("rdm_v4_manifest").join(S2));
    assert_eq!(dir.schema().topics, archive.schema().topics);
    assert_eq!(
        archive.topic("joint_states").resolved_by,
        ResolvedBy::Manifest
    );
    assert_eq!(archive.meta().recorder, dir.meta().recorder);
    assert_eq!(archive.meta().recorder.unwrap().hostname, "rover");
    for name in ["joint_states", "robot_pose", "subsystems_status"] {
        assert_eq!(
            std::fs::read(dir.session.table_path(name)).unwrap(),
            std::fs::read(archive.session.table_path(name)).unwrap(),
            "{name}"
        );
    }
}

#[test]
fn ingest_v4_session_end_to_end() {
    let out = run(&case("rdm_v4_manifest").join(S1));
    for topic in out.schema().topics {
        assert_eq!(topic.resolved_by, ResolvedBy::Manifest, "{}", topic.entry);
        assert_eq!(topic.format, "rdm-yaml-v4");
        assert!(note(&topic, "manifest_type_differs").is_none());
        assert!(out.codes(&topic.entry).is_empty(), "{}", topic.entry);
    }
    // every record is complete, so the cut check keeps the last one
    assert_eq!(out.topic("joint_states").count, 40);
    assert_eq!(out.topic("robot_pose").count, 20);
    assert_eq!(out.topic("subsystems_status").count, 10);
    assert_eq!(
        out.meta().recorder,
        Some(RecorderMeta {
            revision: "8a12e26".into(),
            hostname: "rover".into(),
            start_time_utc: "2026-11-29T09:00:00.000Z".into(),
            timezone: "Europe/Warsaw".into(),
            utc_offset_s: 3600,
        })
    );
}

#[test]
fn corrupt_manifest_falls_back_to_generic_ingest() {
    let out = run(&case("rdm_v4_manifest_corrupt").join(S1));
    let pose = out.topic("robot_pose");
    assert_eq!(pose.resolved_by, ResolvedBy::HeaderName);
    assert_eq!(pose.count, 20);
    assert!(note(&pose, "recorder_filter_period").is_none());
    assert_eq!(out.meta().recorder, None);
    assert_eq!(out.codes("manifest"), ["manifest_unreadable"]);
    let row = out
        .report
        .entries
        .iter()
        .find(|e| e.entry == "manifest")
        .unwrap();
    assert_eq!((row.format.as_str(), row.records), ("", 0));
    assert_eq!(row.warnings[0].count, 1);
    assert!(!row.warnings[0].detail.is_empty());
    assert!(out.schema().topics.iter().all(|t| t.entry != "manifest"));
}

/// A manifest written by a later recorder: the data is read, the user is told.
#[test]
fn newer_manifest_is_reported_and_ignored() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = session_dir(&tmp);
    let records: Vec<_> = (1..4)
        .map(|k| (T0 + k * S, pose(T0 + k * S, false)))
        .collect();
    write(&dir, "pose", "PoseStamped", FormatVersion::V4, &records);
    std::fs::write(
        dir.join("manifest.yaml"),
        "manifest:\n  format_version: 5\n",
    )
    .unwrap();
    let out = run(&dir);
    assert_eq!(out.codes("manifest"), ["manifest_unreadable"]);
    assert_eq!(out.topic("pose").count, 3);
}

// ------------------------------------------------------------------ types

#[test]
fn manifest_type_reconciled_in_finalize() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = session_dir(&tmp);
    let poses: Vec<_> = (1..5)
        .map(|k| (T0 + k * S, pose(T0 + k * S, false)))
        .collect();
    write(&dir, "same", "PoseStamped", FormatVersion::V4, &poses);
    write(&dir, "differs", "PoseStamped", FormatVersion::V4, &poses);
    write(&dir, "not_listed", "PoseStamped", FormatVersion::V4, &poses);
    let bars: Vec<_> = (1..5)
        .map(|k| {
            (
                T0 + k * S,
                msg(&[("a", Val::Int(k)), ("bar_b", Val::Float(0.5))]),
            )
        })
        .collect();
    write(&dir, "unknown", "Bar", FormatVersion::V4, &bars);
    write_manifest(
        &dir,
        vec![
            entry("same", "geometry_msgs/msg/PoseStamped"),
            entry("differs", "geometry_msgs/msg/Twist"),
            entry("unknown", "foo_msgs/msg/Bar"),
            entry("never_recorded", "std_msgs/msg/Bool"),
        ],
    );
    let out = run(&dir);

    let same = out.topic("same");
    assert_eq!(same.resolved_by, ResolvedBy::Manifest);
    assert_eq!(same.full_type.as_deref(), Some("geometry_msgs/PoseStamped"));

    let unknown = out.topic("unknown");
    assert_eq!(unknown.full_type.as_deref(), Some("foo_msgs/Bar"));
    assert_eq!(unknown.short_type.as_deref(), Some("Bar"));
    assert_eq!(unknown.resolved_by, ResolvedBy::Manifest);
    assert_eq!(unknown.count, 4);
    let columns: Vec<&str> = unknown.fields.iter().map(|f| f.column.as_str()).collect();
    assert_eq!(columns, ["a", "bar_b"]);

    let differs = out.topic("differs");
    assert_eq!(
        differs.full_type.as_deref(),
        Some("geometry_msgs/PoseStamped")
    );
    assert_eq!(differs.resolved_by, ResolvedBy::HeaderName);
    assert_eq!(
        note(&differs, "manifest_type_differs").unwrap().params,
        serde_json::json!({
            "manifest_type": "geometry_msgs/Twist",
            "resolved_type": "geometry_msgs/PoseStamped",
        })
    );

    assert_eq!(out.topic("not_listed").resolved_by, ResolvedBy::HeaderName);
    assert_eq!(out.schema().topics.len(), 4);
}

// ------------------------------------------------------------------ timing

fn stats_of(times: &[i64]) -> EntryStats {
    let mut stats = EntryStats::new();
    for (i, t) in times.iter().enumerate() {
        stats.push(*t, &Value::Int(i as i64));
    }
    stats
}

/// 100 samples, one per second.
fn regular() -> EntryStats {
    stats_of(&(0..100).map(|k| k * S).collect::<Vec<_>>())
}

fn finish(stats: &EntryStats, rule: Option<TimingRule>, latched: bool) -> StatsResult {
    stats.finish_with_hints(rule, latched, &cfg(), 200 * S)
}

#[test]
fn timing_latched_entry_is_on_change() {
    let r = finish(&regular(), None, true);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "manifest");
    assert_eq!(r.timing.hold_s, 200.0);
    assert!(r.gaps.is_empty());
}

/// Both manifest flags reach the timing of the ingested topic.
#[test]
fn latched_flags_of_the_manifest_reach_the_topic() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = session_dir(&tmp);
    // regular, except for one silence that a periodic topic reports as a gap
    let times = (1..20).chain(40..60);
    let bools: Vec<_> = times
        .map(|k| (T0 + k * S, msg(&[("data", Val::Bool(k % 2 == 0))])))
        .collect();
    for name in ["transient", "last_only", "plain"] {
        write(&dir, name, "Bool", FormatVersion::V4, &bools);
    }
    write_manifest(
        &dir,
        vec![
            ManifestEntrySpec {
                transient_local: true,
                ..entry("transient", "std_msgs/msg/Bool")
            },
            ManifestEntrySpec {
                last_message_only: true,
                ..entry("last_only", "std_msgs/msg/Bool")
            },
            entry("plain", "std_msgs/msg/Bool"),
        ],
    );
    let out = run(&dir);
    for name in ["transient", "last_only"] {
        let timing = out.topic(name).timing;
        assert_eq!(timing.class, TimingClass::OnChange, "{name}");
        assert_eq!(timing.decided_by, "manifest", "{name}");
        let topic = out.topic(name);
        assert_eq!(
            note(&topic, "timing_on_change").unwrap().params["decided_by"],
            "manifest"
        );
    }
    assert_eq!(out.topic("plain").timing.decided_by, "data");
    assert_ne!(out.topic("plain").timing.class, TimingClass::OnChange);
}

#[test]
fn timing_semantics_rule_beats_manifest() {
    let r = finish(&regular(), Some(TimingRule::Periodic), true);
    assert_eq!(
        r.timing.class,
        TimingClass::Periodic {
            median_interval_s: 1.0
        }
    );
    assert_eq!(r.timing.decided_by, "semantics");
    // a rule that cannot apply (one sample, no interval) leaves the decision to the manifest
    let r = finish(&stats_of(&[S]), Some(TimingRule::Periodic), true);
    assert_eq!(r.timing.decided_by, "manifest");
}

#[test]
fn timing_manifest_never_makes_periodic() {
    // the intervals of `irregular_changing_counter_is_on_change` (stats_timing.rs)
    let times: Vec<i64> = [0, 1, 10, 19, 49, 51, 96, 97].map(|t| t * S).to_vec();
    let r = finish(&stats_of(&times), None, false);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "data");
    assert!(r.gaps.is_empty());

    // the filter period of the manifest is told, and changes nothing
    let tmp = tempfile::tempdir().unwrap();
    let dir = session_dir(&tmp);
    let counter: Vec<_> = (0u64..)
        .zip(&times)
        .map(|(k, t)| (T0 + S + t, msg(&[("data", Val::UInt(k))])))
        .collect();
    write(&dir, "counter", "UInt16", FormatVersion::V4, &counter);
    write_manifest(
        &dir,
        vec![ManifestEntrySpec {
            filter_period_s: Some(3.0),
            ..entry("counter", "std_msgs/msg/UInt16")
        }],
    );
    let topic = run(&dir).topic("counter");
    assert_eq!(topic.timing.class, TimingClass::OnChange);
    assert_eq!(topic.timing.decided_by, "data");
    assert_eq!(
        note(&topic, "recorder_filter_period").unwrap().params,
        serde_json::json!({ "filter_period_s": 3.0 })
    );
}

#[test]
fn timing_filter_period_is_reported() {
    let out = run(&case("rdm_v4_manifest").join(S1));
    let topic = out.topic("subsystems_status");
    assert_eq!(
        note(&topic, "recorder_filter_period").unwrap().params,
        serde_json::json!({ "filter_period_s": 2.0 })
    );
    assert_eq!(topic.timing.decided_by, "data");
    assert_eq!(
        topic.timing.class,
        TimingClass::Periodic {
            median_interval_s: 2.0
        }
    );
}

#[test]
fn timing_fewer_than_three_samples_uses_data_rule() {
    let r = finish(&stats_of(&[S, 2 * S]), None, false);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "data");
}

#[test]
fn no_manifest_keeps_data_decision() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = session_dir(&tmp);
    let poses: Vec<_> = (1..9)
        .map(|k| (T0 + k * S, pose(T0 + k * S, false)))
        .collect();
    write(&dir, "pose", "PoseStamped", FormatVersion::V4, &poses);
    let out = run(&dir);
    assert_eq!(out.topic("pose").timing.decided_by, "data");
    assert_eq!(out.meta().recorder, None);
    assert_eq!(out.report.entries.len(), 1);
}

// ------------------------------------------------------------------ meta.json

#[test]
fn meta_recorder_is_optional_on_the_wire() {
    let mut meta = run(&case("rdm_v4_manifest").join(S1)).meta();
    assert!(meta.recorder.is_some());
    let text = serde_json::to_string(&meta).unwrap();
    assert_eq!(serde_json::from_str::<Meta>(&text).unwrap(), meta);
    meta.recorder = None;
    let text = serde_json::to_string(&meta).unwrap();
    assert!(!text.contains("recorder"), "{text}");
    assert_eq!(serde_json::from_str::<Meta>(&text).unwrap().recorder, None);
}

// ------------------------------------------------------------------ cut check

/// Rows kept and report codes of `pose` for these records.
fn poses_kept(version: FormatVersion, cuts: &[bool]) -> (u64, Vec<String>) {
    let tmp = tempfile::tempdir().unwrap();
    let dir = session_dir(&tmp);
    let records: Vec<_> = (1i64..)
        .zip(cuts)
        .map(|(k, cut)| (T0 + k * S, pose(T0 + k * S, *cut)))
        .collect();
    write(&dir, "pose", "PoseStamped", version, &records);
    let out = run(&dir);
    (out.topic("pose").count, out.codes("pose"))
}

#[test]
fn v4_last_record_missing_leaf_is_dropped() {
    use FormatVersion::{V3, V4};
    let cut = vec!["cut_tail".to_string()];
    // alone in its file, and after a record that lacks the same leaf: only the type can tell
    assert_eq!(poses_kept(V4, &[true]), (0, cut.clone()));
    assert_eq!(poses_kept(V4, &[false, true, true]), (2, cut.clone()));
    // the format layer reports it already: one warning, one record
    assert_eq!(poses_kept(V4, &[false, false, true]), (2, cut));
    assert_eq!(poses_kept(V4, &[false, false, false]), (3, vec![]));
    assert_eq!(poses_kept(V4, &[false]), (1, vec![]));
    // earlier formats keep their rule
    assert_eq!(poses_kept(V3, &[false, true, true]), (3, vec![]));
}

/// Only the last record of a file can be cut, so a leaf the first record lacks too is one the
/// recorder's definition of the type does not have.
#[test]
fn v4_older_message_definition_keeps_the_last_record() {
    use FormatVersion::V4;
    assert_eq!(poses_kept(V4, &[true, true, true]), (3, vec![]));
    assert_eq!(poses_kept(V4, &[true, true]), (2, vec![]));
}

/// The header has the short name only: a type of another package with the same name says nothing
/// about a cut.
#[test]
fn v4_type_that_does_not_fit_drops_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = session_dir(&tmp);
    let record = |k: i64| {
        let value = msg(&[("a", Val::Int(k)), ("b", Val::Float(0.5))]);
        (T0 + k * S, value)
    };
    write(
        &dir,
        "many",
        "Path",
        FormatVersion::V4,
        &[record(1), record(2), record(3)],
    );
    write(&dir, "single", "Path", FormatVersion::V4, &[record(1)]);
    write_manifest(
        &dir,
        vec![
            entry("many", "foo_msgs/msg/Path"),
            entry("single", "foo_msgs/msg/Path"),
        ],
    );
    let out = run(&dir);
    for (name, count) in [("many", 3), ("single", 1)] {
        assert_eq!(out.topic(name).count, count, "{name}");
        assert_eq!(out.codes(name), Vec::<String>::new(), "{name}");
    }
}

#[test]
fn ingest_version_row_for_m4_9() {
    let doc = std::fs::read_to_string(repo().join("docs/cache.md")).unwrap();
    let (_, table) = doc.split_once("### Ingest versions").unwrap();
    let row = table.lines().find(|l| l.contains("| M4.9 |")).unwrap();
    let version: u32 = row.split('|').nth(1).unwrap().trim().parse().unwrap();
    assert!(version <= INGEST_VERSION);
}
