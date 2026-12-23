//! Voxel stream entries: payloads go to `voxels/<entry>/updates.bin` as recorded, the main table
//! keeps their offsets and lengths, history breaks are reported (M1.12).

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use arrow::array::{Array, Int64Array, StringArray, UInt64Array};
use arrow::record_batch::RecordBatch;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_formats::DirSource;
use rde_ingest::{
    CacheDir, CacheStatus, IngestEvent, IngestOptions, IngestReport, ProgressSink, SessionCache,
    SessionKey, TimingConfig, VoxelConfig, ingest,
};
use rde_model::SessionSchema;
use rde_schema::{Registry, Semantics};
use rde_voxels::{VoxelIndex, voxel_dir};
use serde_json::Value as Json;
use sha2::{Digest, Sha256};

const SESSION: &str = "00000000000000000000_2026-11-29_10_00_00";
const ENTRY: &str = "voxels_recording";

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn options() -> IngestOptions {
    IngestOptions {
        memory_budget_mib: 512,
        threads: 2,
        timing: TimingConfig::default(),
        voxels: VoxelConfig::default(),
        registry: Arc::new(Registry::load(&repo().join("schemas/msgs")).unwrap()),
        semantics: Arc::new(Semantics::load(&repo().join("schemas/semantics")).unwrap()),
    }
}

struct NoProgress;

impl ProgressSink for NoProgress {
    fn event(&self, _key: &SessionKey, _event: IngestEvent) {}
}

fn run(tmp: &Path) -> (IngestReport, SessionCache) {
    let source = DirSource::open(&repo().join("fixtures/generated/voxels").join(SESSION)).unwrap();
    let cache = CacheDir::new(tmp.join("cache"));
    let report = ingest(&source, &cache, &options(), &NoProgress).unwrap();
    let session = cache.session(&report.session_key);
    (report, session)
}

fn batches(path: &Path) -> Vec<RecordBatch> {
    ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap())
        .unwrap()
        .build()
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

fn u64s(batches: &[RecordBatch], name: &str) -> Vec<u64> {
    batches
        .iter()
        .flat_map(|b| {
            let a = b
                .column_by_name(name)
                .unwrap_or_else(|| panic!("column {name}"))
                .as_any()
                .downcast_ref::<UInt64Array>()
                .unwrap()
                .clone();
            (0..a.len()).map(move |i| a.value(i))
        })
        .collect()
}

fn i64s(batches: &[RecordBatch], name: &str) -> Vec<i64> {
    batches
        .iter()
        .flat_map(|b| {
            let a = b
                .column_by_name(name)
                .unwrap_or_else(|| panic!("column {name}"))
                .as_any()
                .downcast_ref::<Int64Array>()
                .unwrap()
                .clone();
            (0..a.len()).map(move |i| a.value(i))
        })
        .collect()
}

#[test]
fn ingest_voxels_raw_layout() {
    let tmp = tempfile::tempdir().unwrap();
    let (_, session) = run(tmp.path());
    let table = batches(&session.table_path(ENTRY));
    let schema = table[0].schema();
    let names: Vec<&str> = schema.fields().iter().map(|f| f.name().as_str()).collect();
    for column in [
        "session",
        "sequence",
        "kind",
        "compression",
        "resolution",
        "data_offset",
        "data_len",
    ] {
        assert!(names.contains(&column), "{column} missing in {names:?}");
    }
    assert!(!names.contains(&"data"), "{names:?}");

    let offsets = u64s(&table, "data_offset");
    let lens = u64s(&table, "data_len");
    let updates = std::fs::read(session.voxel_updates_path(ENTRY)).unwrap();
    assert_eq!(updates.len() as u64, lens.iter().sum::<u64>());

    let expected: Json = serde_json::from_str(
        &std::fs::read_to_string(repo().join("fixtures/generated/voxels.expected.json")).unwrap(),
    )
    .unwrap();
    let hashes = expected["sessions"][SESSION]["entries"][ENTRY]["payload_sha256"]
        .as_array()
        .unwrap();
    assert_eq!(hashes.len(), offsets.len());
    for (k, hash) in hashes.iter().enumerate() {
        let start = usize::try_from(offsets[k]).unwrap();
        let end = start + usize::try_from(lens[k]).unwrap();
        let got = hex::encode(Sha256::digest(&updates[start..end]));
        assert_eq!(got, hash.as_str().unwrap(), "record {k}");
    }

    let schema_json: SessionSchema =
        serde_json::from_str(&std::fs::read_to_string(session.schema_path()).unwrap()).unwrap();
    let topic = schema_json
        .topics
        .iter()
        .find(|t| t.entry == ENTRY)
        .unwrap();
    let data_len = topic
        .fields
        .iter()
        .find(|f| f.column == "data_len")
        .expect("data_len listed");
    assert_eq!(data_len.unit.as_deref(), Some("B"));
    assert_eq!(data_len.label.as_deref(), Some("data size"));
    assert_eq!(data_len.role, Some(rde_schema::Role::VoxelStream));
    assert!(!topic.fields.iter().any(|f| f.column == "data_offset"));
}

#[test]
fn ingest_voxels_history_warnings() {
    let tmp = tempfile::tempdir().unwrap();
    let (report, session) = run(tmp.path());
    let warnings = &report
        .entries
        .iter()
        .find(|e| e.entry == ENTRY)
        .unwrap()
        .warnings;
    let details: Vec<&str> = warnings
        .iter()
        .filter(|w| w.code == "voxel_history_break")
        .map(|w| w.detail.as_str())
        .collect();
    assert!(details.contains(&"delta_before_full"), "{details:?}");
    assert!(details.contains(&"new_session"), "{details:?}");
    assert!(
        details.iter().any(|d| d.starts_with("sequence_gap:")),
        "{details:?}"
    );

    // The breaks, recomputed from the main table (FULL = 1, DELTA = 0).
    let table = batches(&session.table_path(ENTRY));
    let t_ns = i64s(&table, "t_ns");
    let sessions = u64s(&table, "session");
    let sequences = u64s(&table, "sequence");
    let kinds = i64s(&table, "kind");
    let mut wanted = Vec::new();
    let mut full_seen = false;
    for i in 0..t_ns.len() {
        if i > 0 {
            if sessions[i] != sessions[i - 1] {
                wanted.push((t_ns[i], "new_session".to_string()));
                full_seen = false;
            } else if sequences[i] != sequences[i - 1] + 1 {
                wanted.push((t_ns[i], "sequence_gap".to_string()));
                let detail = format!("sequence_gap:{}:{}", sequences[i - 1], sequences[i]);
                assert!(
                    details.contains(&detail.as_str()),
                    "{detail} in {details:?}"
                );
            }
        }
        if kinds[i] == 1 {
            full_seen = true;
        } else if !full_seen {
            wanted.push((t_ns[i], "delta_before_full".to_string()));
        }
    }
    wanted.sort();

    let mut got = Vec::new();
    for b in batches(&session.events_path()) {
        let column = |name: &str| {
            b.column_by_name(name)
                .unwrap()
                .as_any()
                .downcast_ref::<StringArray>()
                .unwrap()
                .clone()
        };
        let (entry, kind, field, label) = (
            column("entry"),
            column("kind"),
            column("field"),
            column("label"),
        );
        let t0 = b
            .column_by_name("t0_ns")
            .unwrap()
            .as_any()
            .downcast_ref::<Int64Array>()
            .unwrap()
            .clone();
        for i in 0..b.num_rows() {
            if entry.value(i) == ENTRY && kind.value(i) == "voxel_break" {
                assert!(field.is_null(i));
                got.push((t0.value(i), label.value(i).to_string()));
            }
        }
    }
    got.sort();
    assert_eq!(got, wanted);
    assert!(wanted.len() >= 3);
}

/// One v3 VoxelMapUpdate record with the given `data` text.
fn voxel_record(t_ns: i64, sequence: u64, data: &str) -> String {
    format!(
        "  - timestamp: {t_ns}\n    message:\n      data: {data}\n      compression: 0\n      header:\n        frame_id: \"map\"\n        stamp:\n          sec: 1\n          nanosec: 0\n      kind: 1\n      sequence: {sequence}\n      session: 5\n      resolution: 0.020000\n"
    )
}

#[test]
fn ingest_voxels_payload_not_bytes_is_reported() {
    // The second record's `data` holds 300, which is no byte: its payload cannot be stored as
    // recorded, so the row keeps null `data_offset`/`data_len` and a `bad_record` says so.
    let tmp = tempfile::tempdir().unwrap();
    let session = tmp.path().join("data").join(SESSION);
    std::fs::create_dir_all(&session).unwrap();
    let t0 = 1_795_942_800_000_000_000_i64;
    let mut text =
        format!("data:\n  start_timestamp: {t0}\n  type: \"VoxelMapUpdate\"\n  messages:\n");
    text.push_str(&voxel_record(t0 + 1_000_000_000, 0, "[1, 2, 3]"));
    text.push_str(&voxel_record(t0 + 2_000_000_000, 1, "[1, 300, 3]"));
    text.push_str(&voxel_record(t0 + 3_000_000_000, 2, "[4, 5]"));
    std::fs::write(session.join("v.yaml"), text).unwrap();

    let source = DirSource::open(&session).unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let report = ingest(&source, &cache, &options(), &NoProgress).unwrap();
    let cache_dir = cache.session(&report.session_key);
    let table = batches(&cache_dir.table_path("v"));
    assert_eq!(table.iter().map(RecordBatch::num_rows).sum::<usize>(), 3);
    let lens = table[0]
        .column_by_name("data_len")
        .unwrap()
        .as_any()
        .downcast_ref::<UInt64Array>()
        .unwrap()
        .clone();
    assert_eq!(
        (0..3).map(|i| lens.is_valid(i)).collect::<Vec<_>>(),
        vec![true, false, true]
    );
    assert_eq!(
        std::fs::read(cache_dir.voxel_updates_path("v")).unwrap(),
        vec![1, 2, 3, 4, 5]
    );
    let v = report.entries.iter().find(|e| e.entry == "v").unwrap();
    let bad: Vec<&str> = v
        .warnings
        .iter()
        .filter(|w| w.code == "bad_record")
        .map(|w| w.detail.as_str())
        .collect();
    assert_eq!(
        bad,
        vec!["1::voxel payload is not a byte list"],
        "{:?}",
        v.warnings
    );
}

/// Ingests the only session of the generated case `case` below `tmp`.
fn run_case(case: &str, tmp: &Path) -> (CacheDir, SessionKey, String) {
    let data = repo().join("fixtures/generated").join(case);
    let session = std::fs::read_dir(data)
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.is_dir())
        .unwrap();
    let source = DirSource::open(&session).unwrap();
    let cache = CacheDir::new(tmp.join("cache"));
    let report = ingest(&source, &cache, &options(), &NoProgress).unwrap();
    let source_path = rde_ingest::source_path_text(&session);
    (cache, report.session_key, source_path)
}

/// `(t0_ns, t1_ns, label, value)` of the events of `kind` of `entry`.
fn events_of(
    session: &SessionCache,
    entry: &str,
    kind: &str,
) -> Vec<(i64, i64, String, Option<i64>)> {
    let mut out = Vec::new();
    for b in batches(&session.events_path()) {
        let text = |name: &str| {
            b.column_by_name(name)
                .unwrap()
                .as_any()
                .downcast_ref::<StringArray>()
                .unwrap()
                .clone()
        };
        let int = |name: &str| {
            b.column_by_name(name)
                .unwrap()
                .as_any()
                .downcast_ref::<Int64Array>()
                .unwrap()
                .clone()
        };
        let (entries, kinds, fields, labels) =
            (text("entry"), text("kind"), text("field"), text("label"));
        let (t0, t1, value) = (int("t0_ns"), int("t1_ns"), int("value"));
        for i in 0..b.num_rows() {
            if entries.value(i) == entry && kinds.value(i) == kind {
                assert!(fields.is_null(i));
                out.push((
                    t0.value(i),
                    t1.value(i),
                    labels.value(i).to_string(),
                    value.is_valid(i).then(|| value.value(i)),
                ));
            }
        }
    }
    out
}

#[test]
fn ingest_writes_voxel_events() {
    const VOXELS: &str = "r3v_voxels_recording";
    let tmp = tempfile::tempdir().unwrap();
    let (cache, key, _) = run_case("voxels_gap", tmp.path());
    let session = cache.session(&key);
    let t = i64s(&batches(&session.table_path(VOXELS)), "t_ns");
    assert_eq!(t.len(), 12);
    let end = t[11] + 1;

    let interval = |t0: i64, t1: i64, label: &str| {
        (t0, t1, label.to_string(), Some(i64::from(label == "valid")))
    };
    assert_eq!(
        events_of(&session, VOXELS, "voxel_validity"),
        [
            interval(t[0], t[2], "valid"),
            interval(t[2], t[5], "sequence_gap"),
            interval(t[5], t[6], "valid"),
            interval(t[6], t[8], "new_session"),
            interval(t[8], t[10], "valid"),
            interval(t[10], end, "valid"),
        ]
    );
    let start = |at: i64, label: &str| (at, at, label.to_string(), None);
    assert_eq!(
        events_of(&session, VOXELS, "voxel_resolution"),
        [
            start(t[0], "0.02 m"),
            start(t[5], "0.02 m"),
            start(t[8], "0.02 m"),
            start(t[10], "0.08 m"),
        ]
    );
    let breaks: Vec<(i64, String)> = events_of(&session, VOXELS, "voxel_break")
        .into_iter()
        .map(|(t0, _, label, _)| (t0, label))
        .collect();
    assert_eq!(
        breaks,
        [
            (t[3], "sequence_gap".to_string()),
            (t[7], "new_session".to_string()),
            (t[7], "delta_before_full".to_string()),
        ]
    );
    let index = VoxelIndex::open(&voxel_dir(&session.dir, VOXELS)).unwrap();
    assert!(index.keyframe_at(0, t[0]).is_some());
    assert!(index.keyframe_at(0, t[3]).is_none());
}

#[test]
fn ingest_voxel_cache_row_in_cache_doc() {
    let text = std::fs::read_to_string(repo().join("docs/cache.md")).unwrap();
    let table = text.split("### Ingest versions").nth(1).unwrap();
    assert!(
        table
            .lines()
            .any(|l| l.starts_with('|') && l.contains("| M6.4 |")),
        "no row for M6.4"
    );
}

#[test]
fn other_voxel_settings_make_a_voxel_session_stale() {
    let ingested_with = VoxelConfig {
        lod_levels: vec![0.02, 0.08, 0.32],
        ..VoxelConfig::default()
    };
    let other = VoxelConfig {
        lod_levels: vec![0.02, 0.16],
        ..VoxelConfig::default()
    };
    let timing = TimingConfig::default();
    for (case, with_other) in [
        ("voxels_basic", CacheStatus::Stale),
        ("v3_basic", CacheStatus::Ingested),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let (cache, key, source_path) = run_case(case, tmp.path());
        let status = |voxels| cache.status(&key, &source_path, &timing, voxels);
        assert_eq!(status(&ingested_with), CacheStatus::Ingested, "{case}");
        assert_eq!(status(&other), with_other, "{case}");
    }
}

/// `VmHWM` of this process in KiB.
fn peak_kib() -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .unwrap()
        .lines()
        .find_map(|l| l.strip_prefix("VmHWM:"))
        .and_then(|v| v.trim().strip_suffix(" kB"))
        .and_then(|v| v.parse().ok())
        .unwrap()
}

/// A FULL of `groups` groups with 1152 random half words each, keys ascending: its own canonical
/// form, about 4.5 KiB per group compressed.
fn big_full(groups: i32) -> Vec<u8> {
    let mut state = 0x9e37_79b9_u32;
    let mut random = move || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        state
    };
    let mut payload = Vec::with_capacity(groups as usize * 32_784);
    for g in 0..groups {
        for v in [g / 100, g % 100, 0, 0] {
            payload.extend_from_slice(&v.to_le_bytes());
        }
        for word in 0..4096 {
            let low = if word % 4 == 0 { random() | 1 } else { 0 };
            let high = if word % 32 == 0 { random() | 1 } else { 0 };
            payload.extend_from_slice(&low.to_le_bytes());
            payload.extend_from_slice(&high.to_le_bytes());
        }
    }
    payload
}

/// Writes a v3 session with one FULL record holding `data` (zstd) without building its text in
/// memory.
fn write_full_session(session: &Path, data: &[u8]) {
    use std::io::Write;
    std::fs::create_dir_all(session).unwrap();
    let t0 = 1_795_942_800_000_000_000_i64;
    let mut out = std::io::BufWriter::new(File::create(session.join("v.yaml")).unwrap());
    write!(
        out,
        "data:\n  start_timestamp: {t0}\n  type: \"VoxelMapUpdate\"\n  messages:\n"
    )
    .unwrap();
    write!(
        out,
        "  - timestamp: {}\n    message:\n      data: [",
        t0 + 1
    )
    .unwrap();
    for (i, byte) in data.iter().enumerate() {
        let comma = if i == 0 { "" } else { ", " };
        write!(out, "{comma}{byte}").unwrap();
    }
    write!(
        out,
        "]\n      compression: 1\n      header:\n        frame_id: \"map\"\n        stamp:\n          sec: 1\n          nanosec: 0\n      kind: 1\n      sequence: 0\n      session: 5\n      resolution: 0.020000\n"
    )
    .unwrap();
    out.flush().unwrap();
}

#[test]
#[ignore = "about 300 MiB of voxel data; run with -- --ignored"]
fn big_full_record_keeps_ingest_within_budget() {
    let tmp = tempfile::tempdir().unwrap();
    let session = tmp.path().join("data").join(SESSION);
    let want = {
        let payload = big_full(9600);
        let data = zstd::bulk::compress(&payload, 3).unwrap();
        assert!(data.len() >= 40 << 20, "{} bytes compressed", data.len());
        assert!(payload.len() >= 300 << 20);
        write_full_session(&session, &data);
        Sha256::digest(&payload)
    };
    let source = DirSource::open(&session).unwrap();
    // The budgets of the default and of the small profile.
    for budget_mib in [2048, 1024] {
        let cache = CacheDir::new(tmp.path().join(format!("cache-{budget_mib}")));
        let mut opts = options();
        opts.memory_budget_mib = budget_mib;
        // VmHWM starts again from the memory in use now.
        std::fs::write("/proc/self/clear_refs", "5").unwrap();
        let before = peak_kib();
        let report = ingest(&source, &cache, &opts, &NoProgress).unwrap();
        let growth_mib = (peak_kib() - before) / 1024;
        println!("budget {budget_mib} MiB: peak memory growth {growth_mib} MiB");
        assert!(growth_mib < budget_mib, "{growth_mib} MiB of {budget_mib}");

        let dir = voxel_dir(&cache.session(&report.session_key).dir, "v");
        let index = VoxelIndex::open(&dir).unwrap();
        let keyframe = index.keyframe_at(0, index.validity()[0].t0_ns).unwrap();
        let got = index.read_keyframe(&keyframe).unwrap();
        assert_eq!(Sha256::digest(&got), want);
    }
}

#[test]
fn coverage_topic_is_registered_in_the_schema() {
    let tmp = tempfile::tempdir().unwrap();
    let (cache, key, _) = run_case("voxels_basic", tmp.path());
    let session = cache.session(&key);
    let schema: SessionSchema =
        serde_json::from_str(&std::fs::read_to_string(session.schema_path()).unwrap()).unwrap();
    let source = schema
        .topics
        .iter()
        .find(|t| t.fields.iter().any(|f| f.column == "data_len"))
        .unwrap();
    let entry = format!("{}_coverage", source.entry);
    let topic = schema.topics.iter().find(|t| t.entry == entry).unwrap();
    let table = batches(&session.table_path(&entry));
    let rows: usize = table.iter().map(RecordBatch::num_rows).sum();
    assert!(rows > 0);
    assert_eq!(topic.count, rows as u64);
    assert_eq!(topic.full_type, None);
    let columns: Vec<&str> = topic.fields.iter().map(|f| f.column.as_str()).collect();
    assert_eq!(columns, ["x", "y", "occupied_voxels", "z_min", "z_max"]);
    assert!(topic.fields.iter().all(|f| f.role.is_none()));
    assert!(
        topic
            .fields
            .iter()
            .all(|f| f.min <= f.max && f.min.is_some())
    );
    assert_eq!(
        topic
            .notes
            .iter()
            .map(|n| n.code.as_str())
            .collect::<Vec<_>>(),
        ["derived_from_voxel_map"]
    );
    let t_ns = i64s(&table, "t_ns");
    assert_eq!(topic.first_ns, t_ns.iter().min().copied());
    assert_eq!(topic.last_ns, t_ns.iter().max().copied());
    let names: Vec<&str> = schema.topics.iter().map(|t| t.entry.as_str()).collect();
    assert!(names.is_sorted(), "{names:?}");
}

#[test]
fn a_level_left_out_is_a_warning_of_the_entry() {
    let tmp = tempfile::tempdir().unwrap();
    let data = repo().join("fixtures/generated/voxels").join(SESSION);
    let source = DirSource::open(&data).unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let opts = IngestOptions {
        voxels: VoxelConfig {
            lod_levels: vec![0.02, 0.05],
            ..VoxelConfig::default()
        },
        ..options()
    };
    let report = ingest(&source, &cache, &opts, &NoProgress).unwrap();
    let entry = report.entries.iter().find(|e| e.entry == ENTRY).unwrap();
    let left: Vec<&str> = entry
        .warnings
        .iter()
        .filter(|w| w.code == "voxel_level_left_out")
        .map(|w| w.detail.as_str())
        .collect();
    assert_eq!(left, ["0.05"]);
}
