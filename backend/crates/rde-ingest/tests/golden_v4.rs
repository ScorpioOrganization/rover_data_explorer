//! The golden v4 session: recorded by the real recorder in simulation, with its voxel stream. It
//! is not in the repository (docs/fixtures.md "Real data").

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};

use arrow::array::{Array, AsArray, RecordBatch};
use arrow::datatypes::{Float64Type, Int64Type};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_formats::{Manifest, open_source, read_manifest};
use rde_ingest::{
    CacheDir, IngestEvent, IngestOptions, IngestReport, Meta, ProgressSink, SessionCache,
    SessionKey, TimingConfig, ingest,
};
use rde_model::{SessionSchema, TopicInfo};
use rde_schema::{Registry, ResolvedBy, Semantics};

const VOXELS: &str = "r3v_voxels_recording";

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn session_dir() -> PathBuf {
    PathBuf::from(env!("RDE_REAL_DATA")).join("golden/session_v4")
}

struct NoProgress;

impl ProgressSink for NoProgress {
    fn event(&self, _key: &SessionKey, _event: IngestEvent) {}
}

struct Golden {
    _tmp: tempfile::TempDir,
    manifest: Manifest,
    cache: SessionCache,
    report: IngestReport,
    schema: SessionSchema,
    meta: Meta,
}

/// The session is ingested once for all tests.
static GOLDEN: LazyLock<Golden> = LazyLock::new(|| {
    let source = open_source(&session_dir()).unwrap();
    let manifest = read_manifest(source.as_ref()).unwrap().unwrap();
    let options = IngestOptions {
        memory_budget_mib: 512,
        threads: 2,
        timing: TimingConfig::default(),
        voxels: rde_ingest::VoxelConfig::default(),
        registry: Arc::new(Registry::load(&repo().join("schemas/msgs")).unwrap()),
        semantics: Arc::new(Semantics::load(&repo().join("schemas/semantics")).unwrap()),
    };
    let tmp = tempfile::tempdir().unwrap();
    let dir = CacheDir::new(tmp.path().join("cache"));
    let report = ingest(source.as_ref(), &dir, &options, &NoProgress).unwrap();
    let cache = dir.session(&report.session_key);
    let schema = serde_json::from_slice(&std::fs::read(cache.schema_path()).unwrap()).unwrap();
    let meta = serde_json::from_slice(&std::fs::read(cache.meta_path()).unwrap()).unwrap();
    Golden {
        _tmp: tmp,
        manifest,
        cache,
        report,
        schema,
        meta,
    }
});

fn topic(entry: &str) -> &'static TopicInfo {
    let mut topics = GOLDEN.schema.topics.iter();
    topics
        .find(|t| t.entry == entry)
        .unwrap_or_else(|| panic!("no topic {entry}"))
}

fn table(path: &Path) -> Vec<RecordBatch> {
    ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap())
        .unwrap()
        .build()
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

#[test]
#[cfg_attr(
    not(has_real_data),
    ignore = "needs RDE_REAL_DATA, see docs/fixtures.md"
)]
fn golden_v4_session_ingests_with_empty_entries() {
    // no router in the simulation: the files hold their header only
    for name in ["battery_voltage", "routerboard_status"] {
        assert_eq!(topic(name).count, 0, "{name}");
        let row = GOLDEN.report.entries.iter().find(|e| e.entry == name);
        assert_eq!(row.unwrap().warnings, [], "{name}");
    }
    for name in ["odometry_filtered", "subsystems_status"] {
        let topic = topic(name);
        assert!(topic.count > 0, "{name}");
        assert_eq!(topic.resolved_by, ResolvedBy::Manifest, "{name}");
    }
    // stopped with SIGINT: nothing is cut, and every type is the one the manifest names
    for entry in &GOLDEN.report.entries {
        assert_eq!(entry.warnings, [], "{}", entry.entry);
    }
    for topic in &GOLDEN.schema.topics {
        let differs = topic
            .notes
            .iter()
            .any(|n| n.code == "manifest_type_differs");
        assert!(!differs, "{}: {:?}", topic.entry, topic.notes);
    }
}

#[test]
#[cfg_attr(
    not(has_real_data),
    ignore = "needs RDE_REAL_DATA, see docs/fixtures.md"
)]
fn golden_v4_manifest_matches_the_recorder() {
    assert!(!GOLDEN.manifest.recorder_revision.is_empty());
    // The name of nobody's computer goes into the repository
    assert_eq!(GOLDEN.manifest.rover_hostname, "gazebo-simulation");
    let recorder = GOLDEN.meta.recorder.as_ref().unwrap();
    assert_eq!(recorder.revision, GOLDEN.manifest.recorder_revision);
    assert!(!GOLDEN.manifest.entries.is_empty());
    for entry in &GOLDEN.manifest.entries {
        let end = if entry.compress > 0 {
            "yaml.zst"
        } else {
            "yaml"
        };
        for file in [
            format!("{}.{end}", entry.name),
            format!("{}.backup.{end}", entry.name),
        ] {
            assert!(session_dir().join(&file).is_file(), "{file}");
        }
    }
    // Every entry is a topic; the other topics are the tables derived from the voxel maps.
    let derived = |t: &&TopicInfo| t.notes.iter().any(|n| n.code == "derived_from_voxel_map");
    let recorded = GOLDEN.schema.topics.iter().filter(|t| !derived(t)).count();
    assert_eq!(GOLDEN.manifest.entries.len(), recorded);
    let coverage = GOLDEN.schema.topics.iter().filter(derived).count();
    assert_eq!(GOLDEN.schema.topics.len(), recorded + coverage);
    assert!(coverage > 0);
}

#[test]
#[cfg_attr(
    not(has_real_data),
    ignore = "needs RDE_REAL_DATA, see docs/fixtures.md"
)]
fn golden_v4_session_holds_voxel_entries() {
    let voxels = topic(VOXELS);
    assert!(voxels.count > 0);
    let labels = |column: &str| {
        let field = voxels.fields.iter().find(|f| f.column == column);
        field.unwrap().enum_labels.clone().unwrap_or_default()
    };
    assert!(labels("kind").contains(&(1, "FULL".to_string())));
    assert!(labels("compression").contains(&(1, "ZSTD".to_string())));

    let batches = table(&GOLDEN.cache.table_path(VOXELS));
    let first = &batches[0];
    let ints = |batch: &RecordBatch, name: &str| {
        let column = batch
            .column_by_name(name)
            .unwrap_or_else(|| panic!("no column {name}"));
        arrow::compute::cast(column, &arrow::datatypes::DataType::Int64)
            .unwrap()
            .as_primitive::<Int64Type>()
            .clone()
    };
    assert_eq!(ints(first, "row").value(0), 0);
    assert_eq!(
        ints(first, "kind").value(0),
        1,
        "the first record is a whole map"
    );
    assert_eq!(ints(first, "compression").value(0), 1);
    let resolution = first.column_by_name("resolution").unwrap();
    assert_eq!(resolution.as_primitive::<Float64Type>().value(0), 0.02);

    let (mut stored, mut end) = (0, 0);
    for batch in &batches {
        let (offsets, lens) = (ints(batch, "data_offset"), ints(batch, "data_len"));
        assert_eq!(offsets.null_count(), 0);
        for (offset, len) in offsets.values().iter().zip(lens.values()) {
            assert_eq!(*offset, end);
            end = offset + len;
            stored += len;
        }
    }
    let updates = std::fs::metadata(GOLDEN.cache.voxel_updates_path(VOXELS)).unwrap();
    assert_eq!(i64::try_from(updates.len()).unwrap(), stored);
}

/// Formats v1 to v3 wrote six decimals; v4 writes what reads back to the same number.
#[test]
#[cfg_attr(
    not(has_real_data),
    ignore = "needs RDE_REAL_DATA, see docs/fixtures.md"
)]
fn golden_v4_floats_are_shortest() {
    let batches = table(&GOLDEN.cache.table_path("odometry_filtered"));
    let long = batches.iter().any(|batch| {
        let x = batch.column_by_name("pose.pose.position.x").unwrap();
        let x = x.as_primitive::<Float64Type>();
        x.iter()
            .flatten()
            .any(|v| format!("{v:.6}").parse::<f64>().unwrap() != v)
    });
    assert!(long);
}
