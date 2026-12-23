//! A small memory budget makes the Flattener drain while the entry is read, so tables get
//! several row groups.

use std::fs::File;
use std::path::PathBuf;
use std::sync::Arc;

use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_fixtures::{NameStyle, long::long_session_written_counts, write_long_session};
use rde_formats::DirSource;
use rde_ingest::{
    CacheDir, IngestEvent, IngestOptions, ProgressSink, SessionKey, TimingConfig, ingest,
};
use rde_schema::{Registry, Semantics};

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

struct NoProgress;

impl ProgressSink for NoProgress {
    fn event(&self, _key: &SessionKey, _event: IngestEvent) {}
}

#[test]
fn small_budget_spills_row_groups() {
    let tmp = tempfile::tempdir().unwrap();
    let session = write_long_session(tmp.path(), 1.0, 1, NameStyle::Underscore, false).unwrap();
    let options = IngestOptions {
        memory_budget_mib: 4,
        threads: 1,
        timing: TimingConfig::default(),
        voxels: rde_ingest::VoxelConfig::default(),
        registry: Arc::new(Registry::load(&repo().join("schemas/msgs")).unwrap()),
        semantics: Arc::new(Semantics::load(&repo().join("schemas/semantics")).unwrap()),
    };
    let source = DirSource::open(&session).unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let report = ingest(&source, &cache, &options, &NoProgress).unwrap();
    let path = cache
        .session(&report.session_key)
        .table_path("joint_states");
    let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap()).unwrap();
    let metadata = builder.metadata();
    assert!(
        metadata.num_row_groups() > 1,
        "{} row groups",
        metadata.num_row_groups()
    );
    let written = long_session_written_counts(1.0, 1)["joint_states"];
    assert_eq!(
        u64::try_from(metadata.file_metadata().num_rows()).unwrap(),
        written
    );
}
