//! The ingest pipeline on the golden recordings of the reference recorder (M0.9, deferred by).

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_formats::{Source, open_source, pick_entries};
use rde_ingest::{
    CacheDir, IngestEvent, IngestOptions, IngestReport, ProgressSink, SessionCache, SessionKey,
    TimingConfig, ingest,
};
use rde_schema::{Registry, Semantics};
use serde_json::Value as Json;

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn options() -> IngestOptions {
    IngestOptions {
        memory_budget_mib: 512,
        threads: 2,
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

fn golden() -> PathBuf {
    repo().join("fixtures/golden/0000000")
}

/// The per file part of the summary of the session stored at `path` (`records`: lines starting
/// with `  - timestamp: `, `zstd_ok`: `zstd -t` passed).
fn summary_files(path: &Path) -> Json {
    let summary: Json = serde_json::from_str(
        &std::fs::read_to_string(repo().join("fixtures/golden/0000000.summary.json")).unwrap(),
    )
    .unwrap();
    let stem = path
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .trim_end_matches(".tar.xz")
        .to_string();
    let sessions = summary.get("sessions").unwrap_or(&summary);
    let session = sessions
        .as_object()
        .unwrap()
        .iter()
        .find(|(name, _)| name.replace(':', "_") == stem)
        .map(|(_, value)| value.clone())
        .expect("session in the summary");
    session.get("files").cloned().unwrap_or(session)
}

fn rows(path: &Path) -> u64 {
    let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap()).unwrap();
    u64::try_from(builder.metadata().file_metadata().num_rows()).unwrap()
}

fn run(path: &Path, tmp: &Path) -> (Box<dyn Source>, IngestReport, SessionCache) {
    let source = open_source(path).unwrap();
    let cache = CacheDir::new(tmp.join("cache"));
    let report = ingest(source.as_ref(), &cache, &options(), &NoProgress).unwrap();
    let session = cache.session(&report.session_key);
    (source, report, session)
}

fn golden_item(archive: bool) -> PathBuf {
    std::fs::read_dir(golden())
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.to_str().unwrap().ends_with(".tar.xz") == archive)
        .expect("golden session")
}

#[test]
#[ignore = "needs fixtures/golden (M0.9)"]
fn ingest_golden_archive_clean() {
    let path = golden_item(true);
    let files = summary_files(&path);
    let tmp = tempfile::tempdir().unwrap();
    let (source, report, session) = run(&path, tmp.path());
    let picked = pick_entries(&source.entries().unwrap());
    for entry in &report.entries {
        assert!(
            !entry.warnings.iter().any(|w| w.code == "truncated_stream"),
            "{}: {:?}",
            entry.entry,
            entry.warnings
        );
        let file = picked.iter().find(|p| p.entry_name == entry.entry).unwrap();
        let records = files[&file.path]["records"].as_u64().unwrap();
        assert_eq!(
            rows(&session.table_path(&entry.entry)),
            records,
            "{}",
            entry.entry
        );
    }
}

#[test]
#[ignore = "needs fixtures/golden (M0.9)"]
fn ingest_golden_killed_session() {
    let path = golden_item(false);
    let files = summary_files(&path);
    let tmp = tempfile::tempdir().unwrap();
    let (source, report, session) = run(&path, tmp.path());
    let picked = pick_entries(&source.entries().unwrap());
    for entry in &report.entries {
        let file = picked.iter().find(|p| p.entry_name == entry.entry).unwrap();
        let summary = &files[&file.path];
        let has = |code: &str| entry.warnings.iter().any(|w| w.code == code);
        let broken = file.path.ends_with(".zst") && summary["zstd_ok"] == false;
        assert_eq!(has("truncated_stream"), broken, "{}", entry.entry);
        let records = summary["records"].as_u64().unwrap();
        let got = rows(&session.table_path(&entry.entry));
        if has("cut_tail") {
            assert_eq!(got, records - 1, "{}", entry.entry);
        } else {
            assert_eq!(got, records, "{}", entry.entry);
        }
    }
}
