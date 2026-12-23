//! The ingest pipeline on `.tar.xz` sessions (M1.12): one streaming pass, a second pass only for
//! picked backups.

use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_formats::{DirSource, Source, SourceKind, TarXzSource, list_sessions};
use rde_ingest::{
    CacheDir, IngestEvent, IngestOptions, IngestReport, ProgressSink, SessionCache, SessionKey,
    TimingConfig, ingest,
};
use rde_model::SessionSchema;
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

fn archives() -> PathBuf {
    repo().join("fixtures/generated/archives")
}

/// The file of the `archives` case whose name starts with index `n`.
fn archive_path(n: u32) -> PathBuf {
    let prefix = format!("{n:020}_");
    std::fs::read_dir(archives())
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| {
            let name = p.file_name().unwrap().to_str().unwrap();
            name.starts_with(&prefix) && name.ends_with(".tar.xz")
        })
        .unwrap()
}

fn run(source: &dyn Source, cache: &CacheDir) -> (IngestReport, SessionCache) {
    let report = ingest(source, cache, &options(), &NoProgress).unwrap();
    let session = cache.session(&report.session_key);
    (report, session)
}

fn schema(session: &SessionCache) -> SessionSchema {
    serde_json::from_str(&std::fs::read_to_string(session.schema_path()).unwrap()).unwrap()
}

fn rows(path: &Path) -> u64 {
    let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap()).unwrap();
    u64::try_from(builder.metadata().file_metadata().num_rows()).unwrap()
}

/// Writes every file of the archive below `dir`.
fn extract(source: &TarXzSource, dir: &Path) {
    source
        .for_each_entry(&mut |entry, reader| {
            let path = dir.join(&entry.path);
            std::fs::create_dir_all(path.parent().unwrap())?;
            let mut bytes = Vec::new();
            reader.read_to_end(&mut bytes)?;
            std::fs::write(path, bytes)?;
            Ok(())
        })
        .unwrap();
}

#[test]
fn ingest_tarxz_equals_dir() {
    let archive = TarXzSource::open(&archive_path(0)).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let extracted = tmp.path().join("data").join(&archive.info().name);
    extract(&archive, &extracted);
    let dir = DirSource::open(&extracted).unwrap();

    let cache = CacheDir::new(tmp.path().join("cache"));
    let (_, from_archive) = run(&archive, &cache);
    let (_, from_dir) = run(&dir, &cache);
    let a = schema(&from_archive);
    let b = schema(&from_dir);
    assert_eq!(a.topics.len(), 3);
    assert_eq!(a.topics.len(), b.topics.len());
    assert_eq!((a.start_ns, a.end_ns), (b.start_ns, b.end_ns));
    for (x, y) in a.topics.iter().zip(&b.topics) {
        assert_eq!(x.entry, y.entry);
        assert_eq!(x.count, y.count, "{}", x.entry);
        assert!(x.count > 0, "{}", x.entry);
        assert_eq!(
            (x.first_ns, x.last_ns),
            (y.first_ns, y.last_ns),
            "{}",
            x.entry
        );
        assert_eq!(x.fields, y.fields, "{}", x.entry);
        assert_eq!(
            rows(&from_archive.table_path(&x.entry)),
            rows(&from_dir.table_path(&y.entry)),
            "{}",
            x.entry
        );
    }
    let meta: Json =
        serde_json::from_str(&std::fs::read_to_string(from_archive.meta_path()).unwrap()).unwrap();
    assert_eq!(meta["source_kind"], "tar_xz");
}

#[test]
fn ingest_leftover_prefers_archive() {
    let candidates = list_sessions(&archives()).unwrap();
    let s1 = candidates
        .iter()
        .find(|c| c.info.name.starts_with("00000000000000000001_"))
        .expect("S1 is listed");
    assert_eq!(s1.info.kind, SourceKind::TarXz);
    let source = rde_formats::open_source(&s1.info.path).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let (report, session) = run(source.as_ref(), &cache);
    let meta: Json =
        serde_json::from_str(&std::fs::read_to_string(session.meta_path()).unwrap()).unwrap();
    assert_eq!(meta["source_kind"], "tar_xz");
    assert_eq!(report.entries.len(), 2);
}

#[test]
fn ingest_archive_backup_second_pass() {
    // `x.yaml` is shorter than `x.backup.yaml`: the backup is read in a second pass.
    let backups = repo()
        .join("fixtures/generated/backups")
        .join("00000000000000000000_2026-11-29_10_00_00");
    let tmp = tempfile::tempdir().unwrap();
    let name = "00000000000000000007_2026-11-29_10_00_00";
    let session = tmp.path().join("build").join(name);
    std::fs::create_dir_all(&session).unwrap();
    std::fs::copy(backups.join("main_shorter.yaml"), session.join("x.yaml")).unwrap();
    std::fs::copy(
        backups.join("main_shorter.backup.yaml"),
        session.join("x.backup.yaml"),
    )
    .unwrap();
    assert!(
        std::fs::metadata(session.join("x.yaml")).unwrap().len()
            < std::fs::metadata(session.join("x.backup.yaml"))
                .unwrap()
                .len()
    );
    let data = tmp.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    let archive_file = data.join(format!("{name}.tar.xz"));
    rde_fixtures::write_tar_xz(&session, &archive_file, name, 1_795_939_200).unwrap();

    let expected: Json = serde_json::from_str(
        &std::fs::read_to_string(repo().join("fixtures/generated/backups.expected.json")).unwrap(),
    )
    .unwrap();
    let kept =
        expected["sessions"]["00000000000000000000_2026-11-29_10_00_00"]["entries"]["main_shorter"]
            ["records_kept"]
            .as_u64()
            .unwrap();

    let source = TarXzSource::open(&archive_file).unwrap();
    let cache = CacheDir::new(tmp.path().join("cache"));
    let (report, cache_dir) = run(&source, &cache);
    assert_eq!(rows(&cache_dir.table_path("x")), kept);
    let x = report.entries.iter().find(|e| e.entry == "x").unwrap();
    assert_eq!(x.records, kept);
    assert!(
        x.warnings
            .iter()
            .any(|w| w.code == "used_backup" && w.detail == "main_shorter"),
        "{:?}",
        x.warnings
    );
    assert_eq!(schema(&cache_dir).topics.len(), 1);
}

/// The main entries `for_each_entry` reads completely from a copy of archive 0 cut at `fraction`.
fn cut_archive(dir: &Path, fraction: f64) -> (PathBuf, Vec<String>) {
    let bytes = std::fs::read(archive_path(0)).unwrap();
    let keep = (bytes.len() as f64 * fraction) as usize;
    let cut = dir.join(archive_path(0).file_name().unwrap());
    std::fs::write(&cut, &bytes[..keep]).unwrap();
    let mut complete = Vec::new();
    let _ = TarXzSource::open(&cut)
        .unwrap()
        .for_each_entry(&mut |entry, reader| {
            std::io::copy(reader, &mut std::io::sink())?;
            if entry.role == rde_formats::EntryRole::Main {
                complete.push(entry.entry_name.clone());
            }
            Ok(())
        });
    (cut, complete)
}

#[test]
fn cut_tar_xz_keeps_entries_before_the_damage() {
    let tmp = tempfile::tempdir().unwrap();
    let (cut, complete) = cut_archive(tmp.path(), 0.7);
    assert!(!complete.is_empty(), "the cut must leave complete entries");
    let cache = CacheDir::new(tmp.path().join("cache"));
    let source = TarXzSource::open(&cut).unwrap();
    let (report, session) = run(&source, &cache);
    let topics: Vec<String> = schema(&session)
        .topics
        .into_iter()
        .map(|t| t.entry)
        .collect();
    for name in &complete {
        assert!(topics.contains(name), "{name} missing from {topics:?}");
    }
    assert_eq!(
        topics.len(),
        complete.len(),
        "the damaged entry is not kept"
    );
    let damaged: Vec<_> = report
        .entries
        .iter()
        .flat_map(|e| e.warnings.iter())
        .filter(|w| w.code == "archive_damaged")
        .collect();
    assert_eq!(damaged.len(), 1, "{:?}", report.entries);
    assert!(!damaged[0].detail.is_empty());
}

#[test]
fn cut_tar_xz_without_a_complete_entry_still_fails() {
    let tmp = tempfile::tempdir().unwrap();
    let (cut, complete) = cut_archive(tmp.path(), 0.01);
    assert!(complete.is_empty());
    let cache = CacheDir::new(tmp.path().join("cache"));
    let source = TarXzSource::open(&cut).unwrap();
    assert!(ingest(&source, &cache, &options(), &NoProgress).is_err());
}

/// The tar bytes of archive 0.
fn sample_tar() -> Vec<u8> {
    let mut bytes = Vec::new();
    xz2::read::XzDecoder::new(File::open(archive_path(0)).unwrap())
        .read_to_end(&mut bytes)
        .unwrap();
    bytes
}

/// Offsets of the header and of the data of the tar file whose path ends with `name`.
fn offsets(tar_bytes: &[u8], name: &str) -> (usize, usize) {
    tar::Archive::new(tar_bytes)
        .entries()
        .unwrap()
        .map(Result::unwrap)
        .find(|e| e.path().unwrap().ends_with(name))
        .map(|e| {
            (
                e.raw_header_position() as usize,
                e.raw_file_position() as usize,
            )
        })
        .unwrap()
}

/// Archive 0 in `dir` with `tar_bytes` in a whole xz stream.
fn write_sample(dir: &Path, tar_bytes: &[u8]) -> TarXzSource {
    let mut encoder = xz2::write::XzEncoder::new(Vec::new(), 1);
    encoder.write_all(tar_bytes).unwrap();
    write_archive_bytes(dir, &encoder.finish().unwrap())
}

fn write_archive_bytes(dir: &Path, bytes: &[u8]) -> TarXzSource {
    let path = dir.join(archive_path(0).file_name().unwrap());
    std::fs::write(&path, bytes).unwrap();
    TarXzSource::open(&path).unwrap()
}

/// Archive 0 in `dir`, cut where its stream decodes to a part of the data of file `name`.
fn cut_inside(dir: &Path, name: &str) -> TarXzSource {
    let (_, data) = offsets(&sample_tar(), name);
    let bytes = std::fs::read(archive_path(0)).unwrap();
    let keep = (0..bytes.len())
        .find(|keep| {
            let mut decoded = Vec::new();
            let _ = xz2::read::XzDecoder::new(&bytes[..*keep]).read_to_end(&mut decoded);
            decoded.len() > data + 100
        })
        .unwrap();
    write_archive_bytes(dir, &bytes[..keep])
}

fn topics(session: &SessionCache) -> Vec<String> {
    schema(session)
        .topics
        .into_iter()
        .map(|t| t.entry)
        .collect()
}

/// `(entry, detail)` of every warning with the code.
fn warnings(report: &IngestReport, code: &str) -> Vec<(String, String)> {
    report
        .entries
        .iter()
        .flat_map(|e| e.warnings.iter().map(move |w| (e, w)))
        .filter(|(_, w)| w.code == code)
        .map(|(e, w)| (e.entry.clone(), w.detail.clone()))
        .collect()
}

#[test]
fn a_broken_tar_header_keeps_the_files_before_it() {
    let tmp = tempfile::tempdir().unwrap();
    let mut tar_bytes = sample_tar();
    let (header, _) = offsets(&tar_bytes, "robot_pose.backup.yaml.zst");
    tar_bytes[header..header + 512].fill(0xa5);
    let source = write_sample(tmp.path(), &tar_bytes);
    let cache = CacheDir::new(tmp.path().join("cache"));
    let (report, session) = run(&source, &cache);
    let topics = topics(&session);
    assert_eq!(topics.len(), 2, "{topics:?}");
    assert!(topics.contains(&"errors_counter".to_string()));
    // Garbage starts somewhere before the broken header, so the file next to it is not trusted:
    // its backup is used.
    let damaged = warnings(&report, "archive_damaged");
    assert_eq!(damaged.len(), 1, "{damaged:?}");
    assert_eq!(damaged[0].1, "errors_counter.yaml.zst");
    assert!(
        warnings(&report, "used_backup")
            .iter()
            .any(|(entry, _)| entry == "errors_counter"),
        "{:?}",
        report.entries
    );
}

#[test]
fn a_cut_tar_in_a_whole_xz_stream_drops_the_cut_file() {
    let tmp = tempfile::tempdir().unwrap();
    let tar_bytes = sample_tar();
    let (_, data) = offsets(&tar_bytes, "robot_pose.yaml.zst");
    let source = write_sample(tmp.path(), &tar_bytes[..data + 200]);
    let cache = CacheDir::new(tmp.path().join("cache"));
    let (report, session) = run(&source, &cache);
    assert_eq!(topics(&session).len(), 3);
    assert_eq!(
        warnings(&report, "archive_damaged")[0].1,
        "robot_pose.yaml.zst"
    );
    assert!(
        warnings(&report, "used_backup")
            .iter()
            .any(|(entry, _)| entry == "robot_pose"),
        "the complete backup is read, not the cut main file"
    );
}

#[test]
fn a_cut_inside_the_first_backup_fails() {
    let tmp = tempfile::tempdir().unwrap();
    let source = cut_inside(
        tmp.path(),
        "a_rather_long_recorder_entry_name_that_pushes_the_tar_path_above_one_hundred_bytes.backup.yaml.zst",
    );
    let cache = CacheDir::new(tmp.path().join("cache"));
    let error = ingest(&source, &cache, &options(), &NoProgress).unwrap_err();
    assert_eq!(error.code(), "ingest_corrupt", "{error}");
}

#[test]
fn a_cut_inside_a_later_backup_names_it() {
    let tmp = tempfile::tempdir().unwrap();
    let source = cut_inside(tmp.path(), "robot_pose.backup.yaml.zst");
    let cache = CacheDir::new(tmp.path().join("cache"));
    let (report, session) = run(&source, &cache);
    assert_eq!(topics(&session).len(), 2);
    assert_eq!(
        warnings(&report, "archive_damaged")[0].1,
        "robot_pose.backup.yaml.zst"
    );
    assert!(
        warnings(&report, "used_backup").is_empty(),
        "a cut archive holds no garbage: the files before the cut are trusted"
    );
}

#[test]
fn an_intact_archive_that_is_no_session_still_fails() {
    let tmp = tempfile::tempdir().unwrap();
    let mut tar_bytes = sample_tar();
    let (header, _) = offsets(&tar_bytes, "robot_pose.backup.yaml.zst");
    tar_bytes.truncate(header);
    let mut other = tar::Builder::new(Vec::new());
    let mut head = tar::Header::new_ustar();
    head.set_size(1);
    head.set_mode(0o644);
    head.set_path("another_top/x.yaml").unwrap();
    head.set_cksum();
    other.append(&head, &b"x"[..]).unwrap();
    tar_bytes.extend(other.into_inner().unwrap());
    let source = write_sample(tmp.path(), &tar_bytes);
    let cache = CacheDir::new(tmp.path().join("cache"));
    let error = ingest(&source, &cache, &options(), &NoProgress).unwrap_err();
    assert_eq!(error.code(), "ingest_corrupt", "{error}");
}
