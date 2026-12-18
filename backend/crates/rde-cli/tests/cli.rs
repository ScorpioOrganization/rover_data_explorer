//! `rde inspect` and `rde ingest` through the real binary (M1.13).

use std::path::{Path, PathBuf};

use assert_cmd::Command;
use assert_cmd::cargo::cargo_bin_cmd;
use predicates::prelude::*;
use rde_cli::ingest_cmd::{Profile, profile_limits};
use rde_ingest::IngestReport;
use rde_server::config::{Config, Profile as ServerProfile};
use serde_json::Value as Json;

const SESSION: &str = "00000000000000000000_2026-11-29_10_00_00";

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn case_session(case: &str) -> PathBuf {
    repo().join("fixtures/generated").join(case).join(SESSION)
}

fn expected(case: &str) -> Json {
    let path = repo().join(format!("fixtures/generated/{case}.expected.json"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn rde() -> Command {
    let mut cmd = cargo_bin_cmd!("rde");
    cmd.env_remove("RUST_LOG")
        .env_remove("RDE_CACHE_DIR")
        .env_remove("RDE_SCHEMAS_DIR");
    cmd
}

fn schemas() -> PathBuf {
    repo().join("schemas")
}

fn inspect_json(path: &Path) -> Json {
    let out = rde()
        .arg("inspect")
        .arg(path)
        .arg("--json")
        .arg("--schemas")
        .arg(schemas())
        .assert()
        .success()
        .get_output()
        .stdout
        .clone();
    serde_json::from_slice(&out).unwrap()
}

fn archive(n: u32) -> PathBuf {
    let prefix = format!("{n:020}_");
    std::fs::read_dir(repo().join("fixtures/generated/archives"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| {
            let name = p.file_name().unwrap().to_str().unwrap();
            name.starts_with(&prefix) && name.ends_with(".tar.xz")
        })
        .unwrap()
}

fn ingest(session: &Path, cache: &Path) -> Command {
    ingest_with_schemas(session, cache, &schemas())
}

fn ingest_with_schemas(session: &Path, cache: &Path, schemas: &Path) -> Command {
    let mut cmd = rde();
    cmd.arg("ingest")
        .arg(session)
        .arg("--cache-dir")
        .arg(cache)
        .arg("--schemas")
        .arg(schemas)
        .args(["--threads", "2", "--memory-mib", "256"]);
    cmd
}

/// The `ingested_at` of the one session in the cache.
fn ingested_at(cache: &Path) -> String {
    let sessions = cache.join("sessions");
    let dir = std::fs::read_dir(sessions)
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.join("meta.json").is_file())
        .unwrap();
    let meta: Json =
        serde_json::from_str(&std::fs::read_to_string(dir.join("meta.json")).unwrap()).unwrap();
    meta["ingested_at"].as_str().unwrap().to_string()
}

#[test]
fn inspect_mixed_versions_json() {
    let json = inspect_json(&case_session("mixed_versions"));
    assert_eq!(json["source"]["kind"], "dir");
    assert_eq!(json["source"]["name"], SESSION);
    assert_eq!(json["source"]["index"], 0);
    assert!(json["source"]["size_bytes"].as_u64().unwrap() > 0);
    assert!(json["source"]["start_local"].is_string());
    let entries = json["entries"].as_array().unwrap();
    let expected = expected("mixed_versions");
    let session = &expected["sessions"][SESSION];
    // every file once, in storage order
    let files: Vec<&str> = session["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap())
        .collect();
    let paths: Vec<&str> = entries
        .iter()
        .map(|e| e["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, files);
    for (name, want) in session["entries"].as_object().unwrap() {
        let picked: Vec<&Json> = entries
            .iter()
            .filter(|e| e["entry_name"] == name.as_str() && e["picked"] == true)
            .collect();
        assert_eq!(picked.len(), 1, "{name}");
        assert_eq!(picked[0]["path"], want["picked"], "{name}");
        assert_eq!(picked[0]["format"], want["format"], "{name}");
        assert_eq!(picked[0]["records"], want["records_kept"], "{name}");
        assert_eq!(picked[0]["role"], "main", "{name}");
        assert_eq!(picked[0]["warnings"], serde_json::json!([]), "{name}");
    }
    assert!(json["notes"].is_array());
}

#[test]
fn inspect_text_prints_one_line_per_entry() {
    let out = rde()
        .arg("inspect")
        .arg(case_session("mixed_versions"))
        .arg("--schemas")
        .arg(schemas())
        .assert()
        .success()
        .get_output()
        .stdout
        .clone();
    let text = String::from_utf8(out).unwrap();
    // one line per file (4 entries with a backup each), then the session note of the v1 entry
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 9, "{text}");
    assert!(lines[8].starts_with("note: old_format"), "{text}");
    for format in ["rdm-yaml-v1", "rdm-yaml-v2", "rdm-yaml-v3"] {
        assert!(text.contains(format), "{format} in {text}");
    }
}

/// The `count` of the `old_format` note of `rde inspect --json` (0 when there is none).
fn old_format_count(case: &str) -> u64 {
    let json = inspect_json(&case_session(case));
    let notes: Vec<&Json> = json["notes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["code"] == "old_format")
        .collect();
    assert!(notes.len() <= 1, "{json}");
    notes.first().map_or(0, |n| n["count"].as_u64().unwrap())
}

/// Same count as the session list of the server: the number of v1 topics.
#[test]
fn inspect_old_format_counts_v1_entries() {
    assert_eq!(old_format_count("v1_basic"), 6);
    assert_eq!(old_format_count("mixed_versions"), 1);
    assert_eq!(old_format_count("v3_basic"), 0);
}

#[test]
fn inspect_archive_lists_entries_in_archive_order() {
    let json = inspect_json(&archive(0));
    assert_eq!(json["source"]["kind"], "tar_xz");
    assert_eq!(json["source"]["name"], SESSION);
    let expected = expected("archives");
    let session = &expected["sessions"][format!("{SESSION}.tar.xz")];
    let files: Vec<&str> = session["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap())
        .collect();
    let paths: Vec<&str> = json["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, files);
}

#[test]
fn inspect_cut_plain_shows_cut_tail() {
    let json = inspect_json(&case_session("cut_plain"));
    let entry = json["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["entry_name"] == "cut_in_nested_message" && e["picked"] == true)
        .unwrap();
    let codes: Vec<&str> = entry["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["code"].as_str().unwrap())
        .collect();
    assert!(codes.contains(&"cut_tail"), "{codes:?}");
}

#[test]
fn inspect_partial_archive_rejected() {
    let partial = repo()
        .join("fixtures/generated/archives")
        .join(format!("{:020}_2026-11-29_10_00_00.tar.xz.partial", 1));
    assert!(partial.exists());
    rde()
        .arg("inspect")
        .arg(partial)
        .arg("--schemas")
        .arg(schemas())
        .assert()
        .code(1)
        .stderr(predicate::str::contains("not a session"));
}

#[test]
fn ingest_then_reopen_is_cache_hit() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = tmp.path().join("cache");
    let session = case_session("v3_basic");
    ingest(&session, &cache).assert().success();
    let first = ingested_at(&cache);
    ingest(&session, &cache)
        .assert()
        .success()
        .stdout(predicate::str::contains("cache hit"));
    assert_eq!(ingested_at(&cache), first);
}

#[test]
fn inspect_backups_reports_pick_warnings() {
    let json = inspect_json(&case_session("backups"));
    let entries = json["entries"].as_array().unwrap();
    let details = |name: &str, code: &str| -> Vec<String> {
        entries
            .iter()
            .filter(|e| e["entry_name"] == name && e["picked"] == true)
            .flat_map(|e| e["warnings"].as_array().unwrap().clone())
            .filter(|w| w["code"] == code)
            .map(|w| w["detail"].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(details("main_missing", "used_backup"), ["main_missing"]);
    assert_eq!(details("main_shorter", "used_backup"), ["main_shorter"]);
    assert_eq!(details("plain_and_zst", "plain_and_zst"), [""]);
}

#[test]
fn inspect_unreadable_entry_has_no_format() {
    let json = inspect_json(&case_session("cut_plain"));
    let entry = json["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["entry_name"] == "empty_file" && e["picked"] == true)
        .unwrap();
    assert!(entry["format"].is_null());
    assert!(entry["records"].is_null());
    assert_eq!(entry["warnings"][0]["code"], "unreadable_entry");
    assert_eq!(entry["warnings"][0]["detail"], "empty file");
}

#[test]
fn ingest_cache_hit_with_json_prints_the_stored_report() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = tmp.path().join("cache");
    let session = case_session("v3_basic");
    ingest(&session, &cache).assert().success();
    let out = ingest(&session, &cache)
        .arg("--json")
        .assert()
        .success()
        .get_output()
        .stdout
        .clone();
    let report: IngestReport = serde_json::from_slice(&out).unwrap();
    assert!(!report.entries.is_empty());
}

#[test]
fn ingest_missing_path_exit_1() {
    let tmp = tempfile::tempdir().unwrap();
    ingest(&tmp.path().join("nope"), &tmp.path().join("cache"))
        .assert()
        .code(1)
        .stderr(predicate::str::contains("not a session"));
}

#[test]
fn ingest_json_report() {
    let tmp = tempfile::tempdir().unwrap();
    let out = ingest(&case_session("v3_basic"), &tmp.path().join("cache"))
        .arg("--json")
        .assert()
        .success()
        .get_output()
        .stdout
        .clone();
    let report: IngestReport = serde_json::from_slice(&out).unwrap();
    let expected = expected("v3_basic");
    let entries = expected["sessions"][SESSION]["entries"]
        .as_object()
        .unwrap();
    let mut got: Vec<&str> = report.entries.iter().map(|e| e.entry.as_str()).collect();
    got.sort_unstable();
    let mut want: Vec<&str> = entries.keys().map(String::as_str).collect();
    want.sort_unstable();
    assert_eq!(got, want);
    for entry in &report.entries {
        assert_eq!(entry.format, "rdm-yaml-v3", "{}", entry.entry);
    }
}

#[test]
fn ingest_text_prints_a_line_per_entry_and_a_summary() {
    let tmp = tempfile::tempdir().unwrap();
    let out = ingest(&case_session("v3_basic"), &tmp.path().join("cache"))
        .assert()
        .success()
        .get_output()
        .stdout
        .clone();
    let text = String::from_utf8(out).unwrap();
    let entries = expected("v3_basic")["sessions"][SESSION]["entries"]
        .as_object()
        .unwrap()
        .len();
    assert_eq!(text.lines().count(), entries + 1, "{text}");
    assert!(text.contains("rdm-yaml-v3"));
    assert!(text.lines().last().unwrap().contains("ingested"), "{text}");
}

#[test]
fn ingest_unusable_cache_dir_exit_1() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("a_file");
    std::fs::write(&file, b"x").unwrap();
    let cache = file.join("cache");
    ingest(&case_session("v3_basic"), &cache)
        .assert()
        .code(1)
        .stderr(predicate::str::contains(cache.to_str().unwrap()))
        .stderr(predicate::str::contains("RDE_CACHE_DIR"));
}

#[test]
fn ingest_bad_schemas_dir_exit_1() {
    let tmp = tempfile::tempdir().unwrap();
    let missing = tmp.path().join("no_schemas");
    ingest_with_schemas(
        &case_session("v3_basic"),
        &tmp.path().join("cache"),
        &missing,
    )
    .assert()
    .code(1)
    .stderr(predicate::str::contains("no_schemas"));
}

#[test]
fn ingest_archive_logs_passes_with_rust_log() {
    let tmp = tempfile::tempdir().unwrap();
    ingest(&archive(0), &tmp.path().join("cache"))
        .env("RUST_LOG", "info")
        .assert()
        .success()
        .stderr(predicate::str::contains("archive passes: "));
    // the default filter is `warn`: nothing of the pipeline's info lines
    let tmp = tempfile::tempdir().unwrap();
    ingest(&archive(0), &tmp.path().join("cache"))
        .assert()
        .success()
        .stderr(predicate::str::contains("archive passes").not());
}

#[test]
fn profile_table_matches_server_config() {
    for (cli, server) in [
        (Profile::Default, ServerProfile::Default),
        (Profile::Small, ServerProfile::Small),
    ] {
        let limits = profile_limits(cli);
        let config = Config::defaults(server);
        assert_eq!(limits.memory_budget_mib, config.ingest_memory_budget_mib);
        assert_eq!(limits.threads, config.ingest_threads);
    }
}

#[test]
fn cli_ingest_records_its_timing_in_meta() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = tmp.path().join("cache");
    ingest(&case_session("v3_basic"), &cache).assert().success();
    let dir = std::fs::read_dir(cache.join("sessions"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.join("meta.json").is_file())
        .unwrap();
    let meta: Json =
        serde_json::from_str(&std::fs::read_to_string(dir.join("meta.json")).unwrap()).unwrap();
    assert_eq!(
        meta["timing"],
        serde_json::json!({
            "periodic_hold_factor": 2.5,
            "on_change_cv": 1.0,
            "outlier_factor": 10.0,
        })
    );
}
