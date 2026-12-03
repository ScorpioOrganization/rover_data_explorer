use std::path::PathBuf;

use chrono::NaiveDate;
use rde_fixtures::{NameStyle, write_case};
use rde_formats::{SessionCandidate, SourceKind, SourceWarning, list_sessions};
use serde_json::Value as Json;

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn case_dir(case: &str) -> PathBuf {
    repo().join("fixtures/generated").join(case)
}

fn expected(case: &str) -> Json {
    let text =
        std::fs::read_to_string(repo().join(format!("fixtures/generated/{case}.expected.json")))
            .unwrap();
    serde_json::from_str(&text).unwrap()
}

fn kind_of(value: &Json) -> SourceKind {
    match value.as_str().unwrap() {
        "dir" => SourceKind::Dir,
        "tar_xz" => SourceKind::TarXz,
        other => panic!("kind {other}"),
    }
}

fn session_time() -> chrono::NaiveDateTime {
    NaiveDate::from_ymd_opt(2026, 11, 29)
        .unwrap()
        .and_hms_opt(10, 0, 0)
        .unwrap()
}

#[test]
fn list_sessions_archives_case() {
    let candidates = list_sessions(&case_dir("archives")).unwrap();
    let expected = expected("archives");
    let sessions = expected["sessions"].as_object().unwrap();
    let listed: Vec<&String> = sessions
        .iter()
        .filter(|(_, v)| v["listed"] == true)
        .map(|(k, _)| k)
        .collect();
    let got: Vec<&str> = candidates
        .iter()
        .map(|c| c.relative_path.as_str())
        .collect();
    assert_eq!(got, listed.iter().map(|k| k.as_str()).collect::<Vec<_>>());
    for candidate in &candidates {
        let want = &sessions[&candidate.relative_path];
        assert_eq!(
            candidate.info.kind,
            kind_of(&want["kind"]),
            "{}",
            candidate.relative_path
        );
        let warnings: Vec<&str> = want["source_warnings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w.as_str().unwrap())
            .collect();
        if warnings == ["leftover_directory"] {
            let dir = candidate
                .relative_path
                .strip_suffix(".tar.xz")
                .unwrap()
                .to_string();
            assert_eq!(
                candidate.warnings,
                vec![SourceWarning::LeftoverDirectory { dir }]
            );
        } else {
            assert!(warnings.is_empty());
            assert!(candidate.warnings.is_empty(), "{}", candidate.relative_path);
        }
        if candidate.info.kind == SourceKind::TarXz {
            let file = case_dir("archives").join(&candidate.relative_path);
            assert_eq!(
                candidate.info.size_bytes,
                std::fs::metadata(&file).unwrap().len()
            );
            assert_eq!(
                candidate.info.name,
                candidate.relative_path.strip_suffix(".tar.xz").unwrap()
            );
            assert_eq!(candidate.info.path, file);
            assert!(candidate.info.mtime_ns > 0);
            assert_eq!(candidate.info.start_local, Some(session_time()));
        }
        assert!(!candidate.relative_path.ends_with(".partial"));
        assert!(!candidate.relative_path.ends_with(".deleting"));
    }
    let s1 = candidates
        .iter()
        .find(|c| c.relative_path.starts_with("00000000000000000001"))
        .unwrap();
    assert_eq!(s1.info.kind, SourceKind::TarXz);
    assert_eq!(s1.info.index, Some(1));
}

#[test]
fn list_sessions_names_case() {
    let candidates = list_sessions(&case_dir("names")).unwrap();
    assert_eq!(candidates.len(), 4);
    for (i, c) in candidates.iter().enumerate() {
        assert_eq!(
            c.info.start_local,
            Some(session_time()),
            "{}",
            c.relative_path
        );
        assert_eq!(c.info.index, Some(i as u64));
        assert_eq!(c.info.kind, SourceKind::Dir);
    }
    assert!(
        candidates
            .iter()
            .all(|c| c.relative_path != "notes" && c.relative_path != "readme.txt")
    );
}

#[test]
fn list_sessions_with_real_colons() {
    let tmp = tempfile::tempdir().unwrap();
    let data = write_case("v3_basic", tmp.path(), NameStyle::Colon).unwrap();
    assert_eq!(data, tmp.path().join("v3_basic"));
    let candidates = list_sessions(&data).unwrap();
    assert_eq!(candidates.len(), 1);
    assert!(candidates[0].info.name.contains(':'));
    assert_eq!(candidates[0].info.start_local, Some(session_time()));
}

fn names(candidates: &[SessionCandidate]) -> Vec<&str> {
    candidates
        .iter()
        .map(|c| c.relative_path.as_str())
        .collect()
}

#[test]
fn list_sessions_nested_folders() {
    let tmp = tempfile::tempdir().unwrap();
    let s = "00000000000000000007_2026-11-29_10_00_00";
    for dir in [
        format!("day1/rdm/{s}"),
        format!("day2/{s}"),
        format!("a/b/c/{s}"),
        format!("a/b/c/d/{s}"),
    ] {
        std::fs::create_dir_all(tmp.path().join(dir)).unwrap();
    }
    let candidates = list_sessions(tmp.path()).unwrap();
    assert_eq!(
        names(&candidates),
        vec![
            format!("a/b/c/{s}"),
            format!("day1/rdm/{s}"),
            format!("day2/{s}")
        ]
    );
}

#[test]
fn list_sessions_does_not_follow_symlinks_or_descend_into_sessions() {
    let tmp = tempfile::tempdir().unwrap();
    let s = "00000000000000000007_2026-11-29_10_00_00";
    let inner = "00000000000000000008_2026-11-29_10_00_00";
    std::fs::create_dir_all(tmp.path().join(s).join(inner)).unwrap();
    std::fs::create_dir_all(tmp.path().join("real").join(inner)).unwrap();
    std::os::unix::fs::symlink(tmp.path().join("real"), tmp.path().join("link")).unwrap();
    let candidates = list_sessions(tmp.path()).unwrap();
    assert_eq!(
        names(&candidates),
        vec![s.to_string(), format!("real/{inner}")]
    );
}

#[test]
fn list_sessions_missing_data_dir_is_an_io_error() {
    let tmp = tempfile::tempdir().unwrap();
    assert!(matches!(
        list_sessions(&tmp.path().join("missing")),
        Err(rde_formats::FormatError::Io(_))
    ));
}

/// Sets the mode of `path` (unix permission bits).
fn set_mode(path: &std::path::Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
}

/// A folder below the data dir that cannot be read (`lost+found` of a USB disk) is skipped; the
/// readable sessions are still listed (I4). Root reads any folder, so the test has nothing to
/// check there and returns early.
#[test]
fn unreadable_folder_is_skipped() {
    let tmp = tempfile::tempdir().unwrap();
    let good = "00000000000000000009_2026-11-29_10_00_00";
    std::fs::create_dir_all(tmp.path().join(good)).unwrap();
    std::fs::write(tmp.path().join(good).join("robot_pose.yaml"), b"data:\n").unwrap();
    let locked_folder = tmp.path().join("lost+found");
    std::fs::create_dir_all(locked_folder.join("x")).unwrap();
    // A session directory that cannot be read is skipped as well.
    let locked_session = tmp.path().join("00000000000000000008_2026-11-29_10_00_00");
    std::fs::create_dir_all(&locked_session).unwrap();
    set_mode(&locked_folder, 0o000);
    set_mode(&locked_session, 0o000);
    let readable_anyway = std::fs::read_dir(&locked_folder).is_ok();
    let result = list_sessions(tmp.path());
    set_mode(&locked_folder, 0o755);
    set_mode(&locked_session, 0o755);
    if readable_anyway {
        eprintln!("skipped: running as root, mode 000 does not block reading");
        return;
    }
    let paths: Vec<String> = result
        .unwrap()
        .into_iter()
        .map(|c| c.relative_path)
        .collect();
    assert_eq!(paths, [good]);
}

#[test]
fn unreadable_data_dir_fails() {
    let tmp = tempfile::tempdir().unwrap();
    let data = tmp.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    set_mode(&data, 0o000);
    let readable_anyway = std::fs::read_dir(&data).is_ok();
    let result = list_sessions(&data);
    set_mode(&data, 0o755);
    if readable_anyway {
        eprintln!("skipped: running as root, mode 000 does not block reading");
        return;
    }
    assert!(result.is_err());
}

/// A data dir that can be listed but not searched (mode `r--`): every candidate would fail, so
/// the listing is an error, not an empty list.
#[test]
fn data_dir_without_search_permission_fails() {
    let tmp = tempfile::tempdir().unwrap();
    let data = tmp.path().join("data");
    let session = data.join("00000000000000000007_2026-11-29_10_00_00");
    std::fs::create_dir_all(&session).unwrap();
    std::fs::write(session.join("a.yaml"), b"").unwrap();
    set_mode(&data, 0o444);
    let searchable_anyway = std::fs::metadata(&session).is_ok();
    let result = list_sessions(&data);
    set_mode(&data, 0o755);
    if searchable_anyway {
        eprintln!("skipped: running as root, mode 444 does not block searching");
        return;
    }
    assert!(result.is_err(), "{result:?}");
}
