//! The ingest pipeline on the generated cases and the real excerpts (M1.12).

use std::collections::BTreeMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use arrow::array::{Array, Int64Array, UInt64Array};
use arrow::record_batch::RecordBatch;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_formats::{DirSource, EntryInfo, FormatError, Source, SourceInfo};
use rde_ingest::{
    CacheDir, INGEST_VERSION, IngestEvent, IngestOptions, IngestReport, ProgressSink, SessionCache,
    SessionKey, TimingConfig, ingest,
};
use rde_model::{ColumnType, SessionSchema, TimingClass, TopicInfo};
use rde_schema::{Registry, ResolvedBy, Semantics, TimingRule};
use serde_json::Value as Json;

const SESSION: &str = "00000000000000000000_2026-11-29_10_00_00";

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn options(threads: usize) -> IngestOptions {
    IngestOptions {
        memory_budget_mib: 512,
        threads,
        timing: TimingConfig::default(),
        voxels: rde_ingest::VoxelConfig::default(),
        registry: Arc::new(Registry::load(&repo().join("schemas/msgs")).unwrap()),
        semantics: Arc::new(Semantics::load(&repo().join("schemas/semantics")).unwrap()),
    }
}

struct NoProgress;

impl ProgressSink for NoProgress {
    fn event(&self, _key: &SessionKey, _event: IngestEvent) {}
}

#[derive(Default)]
struct Collect(Mutex<Vec<IngestEvent>>);

impl ProgressSink for Collect {
    fn event(&self, _key: &SessionKey, event: IngestEvent) {
        self.0.lock().unwrap().push(event);
    }
}

fn case_session(case: &str) -> PathBuf {
    repo().join("fixtures/generated").join(case).join(SESSION)
}

fn expected(case: &str) -> Json {
    let text =
        std::fs::read_to_string(repo().join(format!("fixtures/generated/{case}.expected.json")))
            .unwrap();
    serde_json::from_str(&text).unwrap()
}

fn expected_entries(case: &str) -> serde_json::Map<String, Json> {
    expected(case)["sessions"][SESSION]["entries"]
        .as_object()
        .unwrap()
        .clone()
}

struct Ingested {
    _tmp: tempfile::TempDir,
    session: SessionCache,
    report: IngestReport,
}

impl Ingested {
    fn schema(&self) -> SessionSchema {
        serde_json::from_str(&std::fs::read_to_string(self.session.schema_path()).unwrap()).unwrap()
    }

    fn topic(&self, entry: &str) -> TopicInfo {
        self.schema()
            .topics
            .into_iter()
            .find(|t| t.entry == entry)
            .unwrap_or_else(|| panic!("no topic {entry}"))
    }

    fn rows(&self, table: &str) -> u64 {
        rows(&self.session.table_path(table))
    }

    fn codes(&self, entry: &str) -> Vec<(String, String, u32)> {
        self.report
            .entries
            .iter()
            .find(|e| e.entry == entry)
            .unwrap_or_else(|| panic!("no report entry {entry}"))
            .warnings
            .iter()
            .map(|w| (w.code.clone(), w.detail.clone(), w.count))
            .collect()
    }
}

fn ingest_with(source: &dyn Source, opts: &IngestOptions, progress: &dyn ProgressSink) -> Ingested {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let report = ingest(source, &cache, opts, progress).unwrap();
    let session = cache.session(&report.session_key);
    Ingested {
        _tmp: tmp,
        session,
        report,
    }
}

fn ingest_dir(path: &Path) -> Ingested {
    let source = DirSource::open(path).unwrap();
    ingest_with(&source, &options(2), &NoProgress)
}

fn rows(path: &Path) -> u64 {
    let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap()).unwrap();
    u64::try_from(builder.metadata().file_metadata().num_rows()).unwrap()
}

fn batches(path: &Path) -> Vec<RecordBatch> {
    ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap())
        .unwrap()
        .build()
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

fn i64_column(batches: &[RecordBatch], name: &str) -> Vec<i64> {
    batches
        .iter()
        .flat_map(|b| {
            let column = b.column_by_name(name).unwrap();
            let values = column.as_any().downcast_ref::<Int64Array>().unwrap();
            (0..values.len())
                .map(|i| values.value(i))
                .collect::<Vec<_>>()
        })
        .collect()
}

fn u64_column(batches: &[RecordBatch], name: &str) -> Vec<u64> {
    batches
        .iter()
        .flat_map(|b| {
            let column = b.column_by_name(name).unwrap();
            let values = column.as_any().downcast_ref::<UInt64Array>().unwrap();
            (0..values.len())
                .map(|i| values.value(i))
                .collect::<Vec<_>>()
        })
        .collect()
}

fn has_code(codes: &[(String, String, u32)], code: &str) -> bool {
    codes.iter().any(|(c, _, _)| c == code)
}

#[test]
fn ingest_v1_basic_writes_cache() {
    let run = ingest_dir(&case_session("v1_basic"));
    let meta: Json =
        serde_json::from_str(&std::fs::read_to_string(run.session.meta_path()).unwrap()).unwrap();
    assert_eq!(
        meta["ingest_version"].as_u64(),
        Some(u64::from(INGEST_VERSION))
    );
    assert_eq!(meta["source_kind"], "dir");

    let schema = run.schema();
    let entries = expected_entries("v1_basic");
    assert_eq!(schema.topics.len(), entries.len());
    let semantics = options(1).semantics;
    for (name, e) in &entries {
        let topic = run.topic(name);
        assert_eq!(topic.count, e["records_kept"].as_u64().unwrap(), "{name}");
        if topic.count == 0 {
            assert_eq!(topic.timing.class, TimingClass::OnChange, "{name}");
            // A latched entry's `on_change` rule decides first (M1.11 timing table); the data
            // decide for the others.
            let by = if semantics.timing_rule(name) == Some(TimingRule::OnChange) {
                "semantics"
            } else {
                "data"
            };
            assert_eq!(topic.timing.decided_by, by, "{name}");
            assert_eq!(topic.timing.hold_s, 0.0, "{name}");
            assert_eq!(topic.rate_hz, None, "{name}");
        }
    }
    // The header only entry is a topic with no samples.
    let birds_eye = run.topic("birds_eye_enabled");
    assert_eq!(birds_eye.count, 0);
    let raw: Json =
        serde_json::from_str(&std::fs::read_to_string(run.session.schema_path()).unwrap()).unwrap();
    let raw_birds = raw["topics"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["entry"] == "birds_eye_enabled")
        .unwrap();
    assert!(raw_birds["rate_hz"].is_null());

    let pose = &entries["robot_pose"];
    let table = batches(&run.session.table_path("robot_pose"));
    let t_ns = i64_column(&table, "t_ns");
    assert_eq!(t_ns.len() as u64, pose["records_kept"].as_u64().unwrap());
    assert_eq!(t_ns[0], pose["first_recv_ns"].as_i64().unwrap());
    let topic = run.topic("robot_pose");
    assert_eq!(
        topic.full_type.as_deref(),
        Some("geometry_msgs/PoseStamped")
    );
    assert_eq!(topic.resolved_by, ResolvedBy::FieldSet);
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn ingest_v3_resolves_by_header_name() {
    let run = ingest_dir(&case_session("v3_basic"));
    assert_eq!(run.topic("robot_pose").resolved_by, ResolvedBy::HeaderName);
    let state = run.topic("autonomy_manager_state");
    let field = state
        .fields
        .iter()
        .find(|f| f.column == "state")
        .expect("state column");
    assert_eq!(field.ty, ColumnType::Enum);
}

/// v1 has no type line: the recorder's placeholder field of an empty message finds
/// `std_msgs/Empty` by its field set, and the placeholder is no column (m12).
#[test]
fn ingest_v1_empty_message_resolves_as_std_msgs_empty() {
    let run = ingest_dir(&case_session("values_v1"));
    let topic = run.topic("empty_message");
    assert_eq!(topic.full_type.as_deref(), Some("std_msgs/Empty"));
    assert_eq!(topic.resolved_by, ResolvedBy::FieldSet);
    assert!(topic.fields.is_empty(), "{:?}", topic.fields);
    assert!(
        !topic.notes.iter().any(|n| n.code == "extra_fields"),
        "{:?}",
        topic.notes
    );
    assert!(topic.count > 0);
}

/// A v3 record of the header type with fields the type lacks: the values are dropped, a topic
/// note names them (I2).
#[test]
fn ingest_fields_the_type_lacks_are_noted() {
    let data = tempfile::tempdir().unwrap();
    let session = data.path().join(SESSION);
    std::fs::create_dir_all(&session).unwrap();
    let mut yaml = String::from(
        "data:\n  start_timestamp: 1795942800000000000\n  type: \"PoseStamped\"\n  messages:\n",
    );
    for i in 0..3 {
        yaml.push_str(&format!(
            "  - timestamp: 179594280{i}000000000\n    message:\n      covariance_hint: 42\n      \
             pose:\n        orientation:\n          z: 0.0\n          y: 0.0\n          x: 0.0\n          \
             w: 1.0\n        position:\n          extra_w: 7.0\n          z: 0.0\n          y: 0.0\n          \
             x: {i}.0\n      header:\n        frame_id: \"map\"\n        stamp:\n          \
             sec: 1795942800\n          nanosec: 0\n"
        ));
    }
    std::fs::write(session.join("robot_pose.yaml"), yaml).unwrap();
    let run = ingest_dir(&session);
    let topic = run.topic("robot_pose");
    assert_eq!(
        topic.full_type.as_deref(),
        Some("geometry_msgs/PoseStamped")
    );
    assert_eq!(topic.count, 3);
    assert!(
        !topic
            .fields
            .iter()
            .any(|f| f.column == "covariance_hint" || f.column == "pose.position.extra_w")
    );
    let note = topic
        .notes
        .iter()
        .find(|n| n.code == "extra_fields")
        .unwrap_or_else(|| panic!("{:?}", topic.notes));
    assert_eq!(
        note.params,
        serde_json::json!({
            "paths": ["covariance_hint", "pose.position.extra_w"],
            "path_count": 2,
            "count": 3
        })
    );
}

/// Every entry of the report names the file that was read (`contains_zst` of archives).
#[test]
fn ingest_report_names_the_file_read() {
    let run = ingest_dir(&case_session("backups"));
    for (name, e) in expected_entries("backups") {
        let report = run.report.entries.iter().find(|r| r.entry == name).unwrap();
        assert_eq!(report.file, e["picked"].as_str().unwrap(), "{name}");
    }
}

#[test]
fn ingest_mixed_versions_formats_in_report() {
    let run = ingest_dir(&case_session("mixed_versions"));
    for (name, e) in expected_entries("mixed_versions") {
        let report = run.report.entries.iter().find(|r| r.entry == name).unwrap();
        assert_eq!(report.format, e["format"].as_str().unwrap(), "{name}");
        assert_eq!(run.topic(&name).format, report.format, "{name}");
    }
}

#[test]
fn ingest_cut_plain_reports_cut_tails() {
    let run = ingest_dir(&case_session("cut_plain"));
    for (name, e) in expected_entries("cut_plain") {
        let codes = run.codes(&name);
        let cut = codes.iter().filter(|(c, _, _)| c == "cut_tail").count();
        assert_eq!(cut, usize::from(e["cut_tail"] == true), "{name}: {codes:?}");
        assert_eq!(
            run.rows(&name),
            e["records_kept"].as_u64().unwrap(),
            "{name}"
        );
        match e["unreadable"].as_str() {
            Some(reason) => assert!(
                codes.contains(&("unreadable_entry".to_string(), reason.to_string(), 1)),
                "{name}: {codes:?}"
            ),
            None => assert!(!has_code(&codes, "unreadable_entry"), "{name}: {codes:?}"),
        }
    }
    assert!(run.codes("cut_after_complete_record").is_empty());
    assert!(run.codes("cut_in_header").contains(&(
        "unreadable_entry".to_string(),
        "header cut".to_string(),
        1
    )));
    assert!(run.codes("empty_file").contains(&(
        "unreadable_entry".to_string(),
        "empty file".to_string(),
        1
    )));
}

#[test]
fn ingest_cut_zst_reports_truncated_streams() {
    let run = ingest_dir(&case_session("cut_zst"));
    let entries = expected_entries("cut_zst");
    let frame = run.codes("cut_frame");
    assert!(has_code(&frame, "truncated_stream"), "{frame:?}");
    assert_eq!(
        run.rows("cut_frame"),
        entries["cut_frame"]["records_kept"].as_u64().unwrap()
    );
    let last = run.codes("last_only_cut");
    assert!(
        last.contains(&("unreadable_entry".to_string(), "empty file".to_string(), 1)),
        "{last:?}"
    );
    assert_eq!(run.rows("last_only_cut"), 0);
}

#[test]
fn ingest_single_record_rules() {
    let cut = ingest_dir(&case_session("cut_plain"));
    assert_eq!(cut.rows("single_record_complete"), 1);
    assert_eq!(cut.rows("single_record_fewer_fields"), 0);
    assert!(has_code(
        &cut.codes("single_record_fewer_fields"),
        "cut_tail"
    ));
    assert_eq!(cut.topic("single_record_fewer_fields").count, 0);
    let v3 = ingest_dir(&case_session("v3_basic"));
    assert_eq!(v3.rows("path_planner_state"), 1);
}

#[test]
fn ingest_backups_uses_backup_and_says_so() {
    let run = ingest_dir(&case_session("backups"));
    let used = |entry: &str, detail: &str| {
        let codes = run.codes(entry);
        assert!(
            codes.contains(&("used_backup".to_string(), detail.to_string(), 1)),
            "{entry}: {codes:?}"
        );
    };
    used("main_missing", "main_missing");
    used("main_shorter", "main_shorter");
    used("main_empty", "main_shorter");
    assert!(has_code(&run.codes("plain_and_zst"), "plain_and_zst"));
    for (name, e) in expected_entries("backups") {
        assert_eq!(
            run.rows(&name),
            e["records_kept"].as_u64().unwrap(),
            "{name}"
        );
    }
}

#[test]
fn ingest_clock_jump_warns() {
    let run = ingest_dir(&case_session("timing"));
    let codes = run.codes("ping_5_ghz");
    assert!(
        codes.contains(&("clock_backwards".to_string(), String::new(), 1)),
        "{codes:?}"
    );
    assert!(!has_code(&run.codes("ping_2_4_ghz"), "clock_backwards"));
    // Rows stay in file order: `row` counts up while `t_ns` steps back once.
    let table = batches(&run.session.table_path("ping_5_ghz"));
    let row = u64_column(&table, "row");
    assert_eq!(row, (0..row.len() as u64).collect::<Vec<_>>());
    let t_ns = i64_column(&table, "t_ns");
    let back = t_ns.windows(2).filter(|w| w[1] < w[0]).count();
    assert_eq!(back, 1);
}

#[test]
fn ingest_stamp_clock_note() {
    let run = ingest_dir(&case_session("timing"));
    let pose = run.topic("robot_pose");
    let codes: Vec<&str> = pose.notes.iter().map(|n| n.code.as_str()).collect();
    assert!(codes.contains(&"stamp_other_clock"), "{codes:?}");
    let stamp = pose
        .notes
        .iter()
        .find(|n| n.code == "stamp_other_clock")
        .unwrap();
    assert!(stamp.params["median_offset_s"].as_f64().unwrap() > 10.0);
    let timing = pose
        .notes
        .iter()
        .find(|n| n.code == "timing_periodic")
        .expect("timing note");
    assert_eq!(timing.params["decided_by"], "semantics");
    // Stamps 0 to 90 ms before the receive time are the same clock.
    let ping = run.topic("vesc1_current");
    assert!(!ping.notes.iter().any(|n| n.code == "stamp_other_clock"));
    assert!(ping.notes.iter().any(|n| n.code == "timing_periodic"));
}

#[derive(Debug)]
struct EventRowRead {
    entry: String,
    kind: String,
}

fn event_rows(path: &Path) -> Vec<EventRowRead> {
    let mut out = Vec::new();
    for b in batches(path) {
        let entry = b
            .column_by_name("entry")
            .unwrap()
            .as_any()
            .downcast_ref::<arrow::array::StringArray>()
            .unwrap()
            .clone();
        let kind = b
            .column_by_name("kind")
            .unwrap()
            .as_any()
            .downcast_ref::<arrow::array::StringArray>()
            .unwrap()
            .clone();
        for i in 0..b.num_rows() {
            out.push(EventRowRead {
                entry: entry.value(i).to_string(),
                kind: kind.value(i).to_string(),
            });
        }
    }
    out
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn ingest_events_written() {
    let run = ingest_dir(&case_session("timing"));
    let rows = event_rows(&run.session.events_path());
    let count = |entry: &str, kind: &str| {
        rows.iter()
            .filter(|r| r.entry == entry && r.kind == kind)
            .count()
    };
    assert!(count("autonomy_manager_state", "state") > 0, "{rows:?}");
    assert!(count("errors_counter", "counter") > 0, "{rows:?}");
    assert_eq!(count("vesc1_current", "gap"), 1);
    for entry in ["vesc2_current", "ping_2_4_ghz", "robot_pose"] {
        assert_eq!(count(entry, "gap"), 0, "{entry}");
    }
}

#[test]
#[cfg_attr(
    not(has_real_data),
    ignore = "needs RDE_REAL_DATA, see docs/fixtures.md"
)]
fn ingest_real_local_sessions() {
    let text = std::fs::read_to_string(
        PathBuf::from(env!("RDE_REAL_DATA")).join("local-v1.expected.json"),
    )
    .unwrap();
    let expected: Json = serde_json::from_str(&text).unwrap();
    let sessions = expected["sessions"].as_object().unwrap();
    assert_eq!(sessions.len(), 3);
    for (name, session) in sessions {
        let run = ingest_dir(
            &PathBuf::from(env!("RDE_REAL_DATA"))
                .join("local-v1")
                .join(name),
        );
        let entries = session["entries"].as_object().unwrap();
        let header_only = name.starts_with("00000000000000000003_");
        for (entry, e) in entries {
            let kept = e["records_kept"].as_u64().unwrap();
            assert_eq!(run.rows(entry), kept, "{name}/{entry}");
            assert_eq!(run.topic(entry).count, kept, "{name}/{entry}");
            if header_only {
                assert_eq!(kept, 0, "{name}/{entry}");
            }
            let codes = run.codes(entry);
            for bad in [
                "bad_record",
                "cut_tail",
                "truncated_stream",
                "unreadable_entry",
            ] {
                assert!(!has_code(&codes, bad), "{name}/{entry}: {codes:?}");
            }
        }
        assert_eq!(run.schema().topics.len(), entries.len(), "{name}");
    }
}

fn table_contents(session: &SessionCache) -> BTreeMap<String, Vec<RecordBatch>> {
    let mut out = BTreeMap::new();
    for item in std::fs::read_dir(session.dir.join("tables")).unwrap() {
        let path = item.unwrap().path();
        let name = path.file_stem().unwrap().to_str().unwrap().to_string();
        let b = batches(&path);
        let schema = b.first().map(|b| b.schema()).unwrap_or_else(|| {
            ParquetRecordBatchReaderBuilder::try_new(File::open(&path).unwrap())
                .unwrap()
                .schema()
                .clone()
        });
        let all = arrow::compute::concat_batches(&schema, &b).unwrap();
        out.insert(name, vec![all]);
    }
    out
}

#[test]
fn ingest_parallel_equals_serial() {
    let source = DirSource::open(&case_session("v3_basic")).unwrap();
    let one = ingest_with(&source, &options(1), &NoProgress);
    let four = ingest_with(&source, &options(4), &NoProgress);
    assert_eq!(
        std::fs::read_to_string(one.session.schema_path()).unwrap(),
        std::fs::read_to_string(four.session.schema_path()).unwrap()
    );
    let a = table_contents(&one.session);
    let b = table_contents(&four.session);
    assert_eq!(a.keys().collect::<Vec<_>>(), b.keys().collect::<Vec<_>>());
    assert_eq!(a, b);
}

/// `meta.json` records the canonical source path, so `rde ingest` with a relative or dotted path
/// and the server's absolute one name the same source.
#[test]
fn ingest_meta_source_path_is_canonical() {
    let path = case_session("cut_plain");
    assert!(path.to_string_lossy().contains(".."));
    let run = ingest_dir(&path);
    let text = std::fs::read_to_string(run.session.meta_path()).unwrap();
    let meta: Json = serde_json::from_str(&text).unwrap();
    assert_eq!(
        meta["source_path"],
        std::fs::canonicalize(&path).unwrap().display().to_string()
    );
    assert!(
        meta["fingerprinted_at"]
            .as_str()
            .is_some_and(|t| t <= meta["ingested_at"].as_str().unwrap())
    );
}

#[test]
fn ingest_progress_events_order() {
    let source = DirSource::open(&case_session("cut_plain")).unwrap();
    let progress = Collect::default();
    let run = ingest_with(&source, &options(2), &progress);
    let events = progress.0.into_inner().unwrap();
    assert!(matches!(events.first(), Some(IngestEvent::Started { .. })));
    assert_eq!(events.last(), Some(&IngestEvent::Finished { ok: true }));
    let entries = run.report.entries.len();
    assert_eq!(
        events
            .iter()
            .filter(|e| matches!(e, IngestEvent::Started { .. }))
            .count(),
        1
    );
    if let Some(IngestEvent::Started { entries: n }) = events.first() {
        assert_eq!(*n as usize, entries);
    }
    let done: Vec<&String> = events
        .iter()
        .filter_map(|e| match e {
            IngestEvent::EntryDone { entry, .. } => Some(entry),
            _ => None,
        })
        .collect();
    assert_eq!(done.len(), entries);
    let warnings = events
        .iter()
        .filter(|e| matches!(e, IngestEvent::Warning { .. }))
        .count();
    let reported: usize = run.report.entries.iter().map(|e| e.warnings.len()).sum();
    assert!(reported > 0);
    assert_eq!(warnings, reported);
    let fractions: Vec<f32> = events
        .iter()
        .filter_map(|e| match e {
            IngestEvent::Progress { fraction } => Some(*fraction),
            _ => None,
        })
        .collect();
    assert!(!fractions.is_empty());
    assert!(fractions.windows(2).all(|w| w[0] <= w[1]), "{fractions:?}");
    assert_eq!(*fractions.last().unwrap(), 1.0);
}

/// A dir source whose third `open` fails.
struct FailingSource {
    inner: DirSource,
    opens: AtomicUsize,
}

impl Source for FailingSource {
    fn info(&self) -> &SourceInfo {
        self.inner.info()
    }

    fn entries(&self) -> Result<Vec<EntryInfo>, FormatError> {
        self.inner.entries()
    }

    fn open(&self, entry: &EntryInfo) -> Result<Box<dyn Read + Send>, FormatError> {
        if self.opens.fetch_add(1, Ordering::SeqCst) == 2 {
            return Err(std::io::Error::other("disk gone").into());
        }
        self.inner.open(entry)
    }
}

fn session_dir_names(cache: &CacheDir) -> Vec<String> {
    std::fs::read_dir(cache.root.join("sessions"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_str().unwrap().to_string())
        .collect()
}

#[test]
fn ingest_failure_leaves_no_partial_cache() {
    let source = FailingSource {
        inner: DirSource::open(&case_session("v1_basic")).unwrap(),
        opens: AtomicUsize::new(0),
    };
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let result = ingest(&source, &cache, &options(2), &NoProgress);
    let error = result.unwrap_err();
    let key = SessionKey::new(
        &source.info().name,
        &rde_ingest::fingerprint(&source).unwrap(),
    );
    assert!(!cache.session(&key).dir.exists());
    // The failure record carries the code of the error and its text.
    assert_eq!(
        cache.status(
            &key,
            "",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        rde_ingest::CacheStatus::Failed {
            code: error.code().to_string(),
            reason: error.to_string(),
        }
    );
    let names = session_dir_names(&cache);
    assert!(
        names.contains(&format!("{}.failed.json", key.0)),
        "{names:?}"
    );
    assert!(!names.iter().any(|n| n.contains(".tmp-")), "{names:?}");
}

#[test]
fn reingest_replaces_cache() {
    let source = DirSource::open(&case_session("v1_basic")).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let meta = |key: &SessionKey| -> Json {
        serde_json::from_str(&std::fs::read_to_string(cache.session(key).meta_path()).unwrap())
            .unwrap()
    };
    let first = ingest(&source, &cache, &options(2), &NoProgress).unwrap();
    let before = meta(&first.session_key)["ingested_at"]
        .as_str()
        .unwrap()
        .to_string();
    let second = ingest(&source, &cache, &options(2), &NoProgress).unwrap();
    assert_eq!(first.session_key, second.session_key);
    let after = meta(&second.session_key)["ingested_at"]
        .as_str()
        .unwrap()
        .to_string();
    let parse = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap();
    assert!(parse(&after) > parse(&before), "{before} {after}");
    let names = session_dir_names(&cache);
    assert_eq!(
        names.iter().filter(|n| **n == second.session_key.0).count(),
        1
    );
    assert_eq!(names.len(), 1, "{names:?}");
    assert!(!names.iter().any(|n| n.contains(".tmp-")), "{names:?}");
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for item in std::fs::read_dir(from).unwrap() {
        let item = item.unwrap();
        let target = to.join(item.file_name());
        if item.file_type().unwrap().is_dir() {
            copy_dir(&item.path(), &target);
        } else {
            std::fs::copy(item.path(), target).unwrap();
        }
    }
}

fn set_read_only(path: &Path, read_only: bool) {
    use std::os::unix::fs::PermissionsExt;
    let metadata = std::fs::metadata(path).unwrap();
    if metadata.is_dir() {
        for item in std::fs::read_dir(path).unwrap() {
            set_read_only(&item.unwrap().path(), read_only);
        }
    }
    let mode = match (metadata.is_dir(), read_only) {
        (true, true) => 0o555,
        (true, false) => 0o755,
        (false, true) => 0o444,
        (false, false) => 0o644,
    };
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
}

#[test]
fn ingest_reads_data_dir_read_only() {
    let data = tempfile::tempdir().unwrap();
    let session = data.path().join(SESSION);
    copy_dir(&case_session("v1_basic"), &session);
    set_read_only(&session, true);
    let source = DirSource::open(&session).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let result = ingest(&source, &cache, &options(2), &NoProgress);
    // Give the temp dir back its write permission so it can be removed.
    set_read_only(&session, false);
    let report = result.unwrap();
    assert_eq!(report.entries.len(), expected_entries("v1_basic").len());
}
