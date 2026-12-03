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
    CacheDir, IngestEvent, IngestOptions, IngestReport, ProgressSink, SessionCache, SessionKey,
    TimingConfig, ingest,
};
use rde_model::SessionSchema;
use rde_schema::{Registry, Semantics};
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
