use std::path::PathBuf;

use chrono::NaiveDate;
use rde_formats::{DirSource, EntryInfo, EntryRole, FormatError, Source, SourceKind, open_source};
use serde_json::Value as Json;

const SESSION: &str = "00000000000000000000_2026-11-29_10_00_00";

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn expected(case: &str) -> Json {
    let text =
        std::fs::read_to_string(repo().join(format!("fixtures/generated/{case}.expected.json")))
            .unwrap();
    serde_json::from_str(&text).unwrap()
}

fn v1_session() -> PathBuf {
    repo().join("fixtures/generated/v1_basic").join(SESSION)
}

#[test]
fn dir_source_lists_entries_sorted() {
    let source = DirSource::open(&v1_session()).unwrap();
    let entries = source.entries().unwrap();
    let expected = expected("v1_basic");
    let session = &expected["sessions"][SESSION];
    let files: Vec<(String, u64)> = session["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            (
                f["path"].as_str().unwrap().to_string(),
                f["size_bytes"].as_u64().unwrap(),
            )
        })
        .collect();
    let got: Vec<(String, u64)> = entries
        .iter()
        .map(|e| (e.path.clone(), e.size_bytes))
        .collect();
    assert_eq!(got, files);
    assert!(!entries.is_empty());
    for entry in &entries {
        let owner = &session["entries"][&entry.entry_name];
        let listed: Vec<&str> = owner["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f.as_str().unwrap())
            .collect();
        assert!(
            listed.contains(&entry.path.as_str()),
            "{} not in {listed:?}",
            entry.path
        );
        let is_backup = entry.path.contains(".backup.");
        assert_eq!(
            entry.role,
            if is_backup {
                EntryRole::Backup
            } else {
                EntryRole::Main
            }
        );
        assert!(entry.mtime_ns > 0);
    }
}

#[test]
fn dir_source_info_from_name() {
    let source = DirSource::open(&v1_session()).unwrap();
    let info = source.info();
    assert_eq!(info.name, SESSION);
    assert_eq!(info.index, Some(0));
    assert_eq!(
        info.start_local,
        Some(
            NaiveDate::from_ymd_opt(2026, 11, 29)
                .unwrap()
                .and_hms_opt(10, 0, 0)
                .unwrap()
        )
    );
    assert_eq!(info.kind, SourceKind::Dir);
    assert_eq!(info.path, v1_session());
    let total: u64 = source.entries().unwrap().iter().map(|e| e.size_bytes).sum();
    assert_eq!(info.size_bytes, total);
}

#[test]
fn open_reads_the_file_bytes() {
    let source = DirSource::open(&v1_session()).unwrap();
    let entry = source
        .entries()
        .unwrap()
        .into_iter()
        .find(|e| e.path == "robot_pose.yaml")
        .unwrap();
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut source.open(&entry).unwrap(), &mut bytes).unwrap();
    assert_eq!(bytes.len() as u64, entry.size_bytes);
    assert_eq!(
        bytes,
        std::fs::read(v1_session().join("robot_pose.yaml")).unwrap()
    );
}

#[test]
fn for_each_entry_visits_every_file_once_in_path_order() {
    let source = DirSource::open(&v1_session()).unwrap();
    let entries = source.entries().unwrap();
    let mut visited: Vec<(EntryInfo, Vec<u8>)> = Vec::new();
    source
        .for_each_entry(&mut |entry, reader| {
            let mut bytes = Vec::new();
            reader.read_to_end(&mut bytes)?;
            visited.push((entry.clone(), bytes));
            Ok(())
        })
        .unwrap();
    let paths: Vec<&str> = visited.iter().map(|(e, _)| e.path.as_str()).collect();
    let want: Vec<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    assert_eq!(paths, want);
    for (entry, bytes) in &visited {
        assert_eq!(bytes.len() as u64, entry.size_bytes);
    }
}

#[test]
fn open_source_rejects_partial_and_deleting() {
    let root = repo().join("fixtures/generated/archives");
    for name in [
        "00000000000000000001_2026-11-29_10_00_00.tar.xz.partial",
        "00000000000000000003_2026-11-29_10_00_00.deleting",
    ] {
        match open_source(&root.join(name)) {
            Err(FormatError::NotASession(path)) => assert_eq!(path, root.join(name)),
            other => panic!("{name}: expected NotASession, got {:?}", other.err()),
        }
    }
}

#[test]
fn open_source_rejects_plain_files_and_missing_paths() {
    let root = repo().join("fixtures/generated/names");
    assert!(matches!(
        open_source(&root.join("readme.txt")),
        Err(FormatError::NotASession(_))
    ));
    assert!(matches!(
        open_source(&root.join("nope")),
        Err(FormatError::NotASession(_))
    ));
}

#[test]
fn open_source_opens_a_directory() {
    let source = open_source(&v1_session()).unwrap();
    assert_eq!(source.info().kind, SourceKind::Dir);
}

#[test]
fn not_a_session_display() {
    let error = FormatError::NotASession(PathBuf::from("/data/x"));
    assert_eq!(error.to_string(), "not a session: /data/x");
}
