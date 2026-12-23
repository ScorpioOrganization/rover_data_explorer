//! Derived columns (yaw, pitch, roll, speed) written at ingest (M3.2), on the generated cases.

use std::fs::File;
use std::path::PathBuf;
use std::sync::Arc;

use arrow::array::{Array, Float64Array};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_formats::DirSource;
use rde_ingest::{
    CacheDir, IngestEvent, IngestOptions, ProgressSink, SessionCache, SessionKey, TimingConfig,
    ingest,
};
use rde_model::{SessionSchema, TimingClass, TopicInfo};
use rde_schema::{Registry, Role, Semantics};

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

struct NoProgress;

impl ProgressSink for NoProgress {
    fn event(&self, _key: &SessionKey, _event: IngestEvent) {}
}

struct Ingested {
    _tmp: tempfile::TempDir,
    session: SessionCache,
    schema: SessionSchema,
}

impl Ingested {
    fn topic(&self, entry: &str) -> &TopicInfo {
        self.schema
            .topics
            .iter()
            .find(|t| t.entry == entry)
            .unwrap_or_else(|| panic!("no topic {entry}"))
    }
}

/// Ingests the only session of a generated case into a temporary cache.
fn ingest_fixture(case: &str) -> Ingested {
    let dir = repo().join("fixtures/generated").join(case);
    let sessions: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|item| item.unwrap().path())
        .filter(|p| p.is_dir())
        .collect();
    assert_eq!(sessions.len(), 1, "{case} must hold one session");
    let options = IngestOptions {
        memory_budget_mib: 512,
        threads: 2,
        timing: TimingConfig::default(),
        voxels: rde_ingest::VoxelConfig::default(),
        registry: Arc::new(Registry::load(&repo().join("schemas/msgs")).unwrap()),
        semantics: Arc::new(Semantics::load(&repo().join("schemas/semantics")).unwrap()),
    };
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let source = DirSource::open(&sessions[0]).unwrap();
    let report = ingest(&source, &cache, &options, &NoProgress).unwrap();
    let session = cache.session(&report.session_key);
    let schema =
        serde_json::from_str(&std::fs::read_to_string(session.schema_path()).unwrap()).unwrap();
    Ingested {
        _tmp: tmp,
        session,
        schema,
    }
}

fn read_f64(case: &str, table: &str, column: &str) -> Vec<Option<f64>> {
    let run = ingest_fixture(case);
    let file = File::open(run.session.table_path(table)).unwrap();
    let reader = ParquetRecordBatchReaderBuilder::try_new(file)
        .unwrap()
        .build()
        .unwrap();
    let mut out = Vec::new();
    for batch in reader {
        let batch = batch.unwrap();
        let values = batch
            .column_by_name(column)
            .unwrap_or_else(|| panic!("no column {column}"))
            .as_any()
            .downcast_ref::<Float64Array>()
            .unwrap()
            .clone();
        out.extend(values.iter());
    }
    out
}

#[test]
fn robot_pose_has_derived_fields_marked() {
    let run = ingest_fixture("m3_pose_gap");
    let pose = run.topic("robot_pose");
    for (f, unit) in [
        ("robot_pose.pose.orientation.yaw", "rad"),
        ("robot_pose.pose.orientation.pitch", "rad"),
        ("robot_pose.pose.orientation.roll", "rad"),
        ("robot_pose.pose.position.speed", "m/s"),
    ] {
        let fi = pose.fields.iter().find(|x| x.field == f).expect(f);
        assert!(fi.derived);
        assert_eq!(fi.unit.as_deref(), Some(unit));
        assert_eq!(format!("robot_pose.{}", fi.column), f);
    }
    assert!(
        pose.fields
            .iter()
            .filter(|x| !x.field.contains("yaw")
                && !x.field.contains("pitch")
                && !x.field.contains("roll")
                && !x.field.ends_with("speed"))
            .all(|x| !x.derived)
    );
}

#[test]
fn derived_stats_describe_the_column() {
    let run = ingest_fixture("m3_pose_gap");
    let pose = run.topic("robot_pose");
    let speed = pose
        .fields
        .iter()
        .find(|f| f.field == "robot_pose.pose.position.speed")
        .unwrap();
    assert!((speed.min.unwrap() - 0.5).abs() < 1e-9);
    assert!((speed.max.unwrap() - 0.5).abs() < 1e-9);
    assert_eq!(speed.null_count, 2); // the first sample and the first one after the gap
}

#[test]
fn yaw_from_quaternion() {
    let yaw = read_f64("m3_pose_gap", "robot_pose", "pose.orientation.yaw");
    assert_eq!(yaw.len(), 120);
    assert!((yaw[0].unwrap() - 0.0).abs() < 1e-9); // t = 0
    assert!((yaw[60].unwrap() - std::f64::consts::FRAC_PI_2).abs() < 1e-5); // t = 120
    let pitch = read_f64("m3_pose_gap", "robot_pose", "pose.orientation.pitch");
    assert!(pitch.iter().all(|p| p.unwrap().abs() < 1e-5));
}

#[test]
fn speed_is_null_after_gap_longer_than_hold() {
    let s = read_f64("m3_pose_gap", "robot_pose", "pose.position.speed");
    assert_eq!(s[0], None); // t = 0, no previous sample
    assert!((s[1].unwrap() - 0.5).abs() < 1e-9); // t = 1
    assert!((s[59].unwrap() - 0.5).abs() < 1e-9); // t = 59
    assert_eq!(s[60], None); // t = 120, gap of 61 s > hold 2.5 s
    assert!((s[61].unwrap() - 0.5).abs() < 1e-9); // t = 121
    assert!(s.iter().flatten().all(|v| *v < 1.0)); // no spike anywhere
}

/// Precondition from the M1.7 entry rule: the speed gap rule uses this hold.
#[test]
fn robot_pose_is_periodic_by_semantics() {
    let run = ingest_fixture("m3_pose_gap");
    let t = &run.topic("robot_pose").timing;
    assert!(
        matches!(t.class, TimingClass::Periodic { median_interval_s } if (median_interval_s - 1.0).abs() < 1e-9)
    );
    assert!((t.hold_s - 2.5).abs() < 1e-9);
    assert_eq!(t.decided_by, "semantics");
}

#[test]
fn unresolved_type_gets_no_derived_fields() {
    let run = ingest_fixture("m3_bins");
    assert!(run.topic("probe").fields.iter().all(|f| !f.derived));
}

/// `geometry_msgs/Pose` and `nav_msgs/Path` rules: a goal has position roles and a yaw, a path
/// has the roles on its child table fields and no derived column.
#[test]
fn pose_and_path_semantics() {
    let run = ingest_fixture("m3_pose_gap");
    let goal = run.topic("path_planner_set_goal");
    let role = |name: &str| {
        goal.fields
            .iter()
            .find(|f| f.column == name)
            .expect(name)
            .role
    };
    assert_eq!(role("position.x"), Some(Role::PositionX));
    assert_eq!(role("position.y"), Some(Role::PositionY));
    assert_eq!(role("position.z"), Some(Role::PositionZ));
    let derived: Vec<&str> = goal
        .fields
        .iter()
        .filter(|f| f.derived)
        .map(|f| f.column.as_str())
        .collect();
    assert_eq!(derived, ["orientation.yaw"]);

    let path = run.topic("path_planner_path");
    assert!(path.fields.iter().all(|f| !f.derived));
    let poses = path
        .children
        .iter()
        .find(|c| c.table == "path_planner_path__poses");
    let poses = poses.expect("child table of poses");
    for (suffix, want) in [
        ("pose.position.x", Role::PositionX),
        ("pose.position.y", Role::PositionY),
    ] {
        let f = poses
            .fields
            .iter()
            .find(|f| f.field.ends_with(suffix))
            .expect(suffix);
        assert_eq!(f.role, Some(want), "{suffix}");
        assert_eq!(f.unit.as_deref(), Some("m"), "{suffix}");
        assert!(!f.derived);
    }
}

#[test]
fn routerboard_link_fields_have_units() {
    let run = ingest_fixture("m3_pose_gap");
    let radio = run.topic("routerboard_base_link_2_4ghz");
    for (f, unit) in [
        ("signal_dbm", "dBm"),
        ("tx_rate_mbps", "Mbit/s"),
        ("rx_rate_mbps", "Mbit/s"),
        ("tx_throughput_bps", "bit/s"),
        ("rx_throughput_bps", "bit/s"),
    ] {
        let name = format!("routerboard_base_link_2_4ghz.{f}");
        let fi = radio.fields.iter().find(|x| x.field == name).expect(&name);
        assert_eq!(fi.unit.as_deref(), Some(unit), "{name}");
    }
}
