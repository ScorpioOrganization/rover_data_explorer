//! The generated fixture cases: determinism, agreement with the committed files, and the
//! expectations that M1 tests rely on (`<case>.expected.json`).

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use rde_fixtures::long::{long_session_written_counts, model, predicted_bytes, write_long_session};
use rde_fixtures::{NameStyle, case_names, write_case};
use serde_json::Value;
use sha2::{Digest, Sha256};

/// Every file below `dir` as (path relative to `dir` with `/`, bytes), byte sorted.
fn tree(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if entry.file_type().unwrap().is_dir() {
                // An empty directory still shows up, so a missing one is a difference.
                out.insert(
                    format!("{}/", path.strip_prefix(base).unwrap().display()),
                    Vec::new(),
                );
                walk(base, &path, out);
            } else {
                out.insert(
                    path.strip_prefix(base).unwrap().display().to_string(),
                    std::fs::read(&path).unwrap(),
                );
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn generated_dir() -> PathBuf {
    repo_root().join("fixtures/generated")
}

fn expected(case: &str) -> Value {
    let path = generated_dir().join(format!("{case}.expected.json"));
    serde_json::from_slice(&std::fs::read(&path).unwrap_or_else(|e| panic!("{path:?}: {e}")))
        .unwrap()
}

/// The `entries` object of the only listed session of a case.
fn only_session(expected: &Value) -> (&String, &Value) {
    let listed: Vec<_> = expected["sessions"]
        .as_object()
        .unwrap()
        .iter()
        .filter(|(_, s)| s["listed"] == true)
        .collect();
    assert_eq!(listed.len(), 1, "one listed session");
    listed[0]
}

#[test]
fn case_names_are_the_ones_of_the_plan() {
    let mut names = case_names().to_vec();
    names.sort_unstable();
    assert_eq!(names, case_names(), "the registry is in alphabetical order");
    let mut plan = [
        "v1_basic",
        "v2_basic",
        "v3_basic",
        "mixed_versions",
        "values_v3",
        "values_v1",
        "strings",
        "cut_plain",
        "cut_zst",
        "backups",
        "archives",
        "header_only",
        "names",
        "timing",
        "voxels",
        "voxels_basic",
        "voxels_gap",
        "voxels_no_initial_full",
        "voxels_rover",
        "rdm_v4_complete",
        "rdm_v4_cut",
        "rdm_v4_manifest",
        "rdm_v4_manifest_corrupt",
        "rdm_v4_strings",
        "rdm_v4_values",
        "drive_short_v3",
        "m3_pose_gap",
        "m3_bins",
        "m3_v1_no_pose",
        "rover_scene",
    ];
    plan.sort_unstable();
    assert_eq!(names, plan);
}

#[test]
fn generation_is_deterministic() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    for case in case_names() {
        write_case(case, a.path(), NameStyle::Underscore).unwrap();
        write_case(case, b.path(), NameStyle::Underscore).unwrap();
    }
    let (ta, tb) = (tree(a.path()), tree(b.path()));
    assert_eq!(
        ta.keys().collect::<Vec<_>>(),
        tb.keys().collect::<Vec<_>>(),
        "file names"
    );
    for (path, bytes) in &ta {
        assert!(bytes == &tb[path], "{path} differs between two runs");
    }
    for case in case_names() {
        assert!(
            ta.contains_key(&format!("{case}.expected.json")),
            "{case}.expected.json"
        );
    }
}

#[test]
fn committed_fixtures_are_current() {
    let fresh = tempfile::tempdir().unwrap();
    for case in case_names() {
        write_case(case, fresh.path(), NameStyle::Underscore).unwrap();
    }
    let mut committed = tree(&generated_dir());
    // The README is written by hand; everything else is generated.
    committed
        .remove("README.md")
        .expect("fixtures/generated/README.md");
    let fresh = tree(fresh.path());
    assert_eq!(
        committed.keys().collect::<Vec<_>>(),
        fresh.keys().collect::<Vec<_>>(),
        "file lists differ: regenerate with ./dev rde-fixtures generate --out ../fixtures/generated"
    );
    for (path, bytes) in &fresh {
        assert!(
            bytes == &committed[path],
            "{path} is stale: regenerate with ./dev rde-fixtures generate --out ../fixtures/generated"
        );
    }
}

#[test]
fn colon_style_uses_colons() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = write_case("v3_basic", tmp.path(), NameStyle::Colon).unwrap();
    let dirs: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap())
        .filter(|e| e.file_type().unwrap().is_dir())
        .map(|e| e.file_name().into_string().unwrap())
        .collect();
    assert_eq!(dirs.len(), 1, "{dirs:?}");
    let name = &dirs[0];
    let b = name.as_bytes();
    // ^\d{20}_\d{4}-\d{2}-\d{2}_\d{2}:\d{2}:\d{2}$
    assert_eq!(b.len(), 20 + 1 + 10 + 1 + 8, "{name}");
    let digit = |i: usize| b[i].is_ascii_digit();
    assert!((0..20).all(digit), "{name}");
    assert_eq!(b[20], b'_');
    assert!(
        [21, 22, 23, 24, 26, 27, 29, 30].into_iter().all(digit),
        "{name}"
    );
    assert_eq!((b[25], b[28], b[31]), (b'-', b'-', b'_'), "{name}");
    assert!([32, 33, 35, 36, 38, 39].into_iter().all(digit), "{name}");
    assert_eq!((b[34], b[37]), (b':', b':'), "{name}");
    // The committed style has no colon.
    let tmp = tempfile::tempdir().unwrap();
    write_case("v3_basic", tmp.path(), NameStyle::Underscore).unwrap();
    assert!(tree(tmp.path()).keys().all(|p| !p.contains(':')));
}

#[test]
fn write_case_rejects_unknown_names() {
    let tmp = tempfile::tempdir().unwrap();
    assert!(write_case("no_such_case", tmp.path(), NameStyle::Underscore).is_err());
}

#[test]
fn cut_plain_expectations() {
    let json = expected("cut_plain");
    let (_, session) = only_session(&json);
    let entries = session["entries"].as_object().unwrap();
    for name in [
        "cut_in_timestamp_line",
        "cut_after_timestamp_line",
        "cut_in_nested_message",
        "cut_after_newline_fewer_fields",
        "cut_after_complete_record",
        "cut_in_header",
        "single_record_complete",
        "single_record_cut",
        "single_record_fewer_fields",
        "empty_file",
    ] {
        assert!(entries.contains_key(name), "{name}");
    }
    assert_eq!(entries.len(), 10);
    for (name, e) in entries.iter().filter(|(n, _)| n.starts_with("cut_")) {
        if name == "cut_after_complete_record" || name == "cut_in_header" {
            continue;
        }
        assert_eq!(e["cut_tail"], true, "{name}");
        let written = e["records_written"].as_u64().unwrap();
        assert_eq!(e["records_read"].as_u64().unwrap(), written - 1, "{name}");
    }
    let complete = &entries["cut_after_complete_record"];
    assert_eq!(complete["cut_tail"], false);
    assert_eq!(complete["records_read"], complete["records_written"]);
    let fewer = &entries["single_record_fewer_fields"];
    assert_eq!(fewer["records_read"], 1);
    assert_eq!(fewer["records_kept"], 0);
    assert_eq!(entries["empty_file"]["records_read"], 0);
    assert_eq!(entries["single_record_complete"]["records_read"], 1);
    assert_eq!(entries["single_record_cut"]["records_read"], 0);
    assert_eq!(entries["single_record_cut"]["cut_tail"], true);
    // main and backup are cut identically
    let dir = generated_dir().join("cut_plain");
    let session_name = only_session(&json).0;
    for name in entries.keys().filter(|n| *n != "empty_file") {
        let main = std::fs::read(dir.join(session_name).join(format!("{name}.yaml"))).unwrap();
        let backup =
            std::fs::read(dir.join(session_name).join(format!("{name}.backup.yaml"))).unwrap();
        assert!(main == backup, "{name}");
    }
}

#[test]
fn cut_zst_expectations() {
    let json = expected("cut_zst");
    let (session_name, session) = only_session(&json);
    let entries = session["entries"].as_object().unwrap();
    let cut = &entries["cut_frame"];
    assert_eq!(cut["truncated_stream"], true);
    let written = cut["records_written"].as_u64().unwrap();
    assert_eq!(cut["records_read"].as_u64().unwrap(), written - 1);
    let concatenated = &entries["concatenated"];
    assert_eq!(
        concatenated["records_read"],
        concatenated["records_written"]
    );
    assert_eq!(concatenated["truncated_stream"], false);
    assert_eq!(entries["clean"]["truncated_stream"], false);
    assert_eq!(entries["last_only"]["records_read"], 1);
    assert_eq!(entries["last_only_cut"]["truncated_stream"], true);
    assert_eq!(entries["last_only_cut"]["records_read"], 0);
    let big = &entries["cut_mid_large_record"];
    assert_eq!(big["truncated_stream"], true);
    assert_eq!(big["cut_tail"], true);
    assert_eq!(
        big["records_read"].as_u64().unwrap(),
        big["records_written"].as_u64().unwrap() - 1
    );
    // decoded_bytes is what a streaming decoder returns: check it on the files.
    for (name, e) in entries {
        let path = generated_dir()
            .join("cut_zst")
            .join(session_name)
            .join(e["picked"].as_str().unwrap());
        let data = std::fs::read(&path).unwrap();
        let mut decoder = zstd::stream::read::Decoder::new(&data[..]).unwrap();
        let mut got = 0usize;
        let mut buf = [0u8; 4096];
        loop {
            match decoder.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => got += n,
            }
        }
        assert_eq!(got as u64, e["decoded_bytes"].as_u64().unwrap(), "{name}");
    }
    // The large record is above 300 KiB of text.
    let large = &entries["cut_mid_large_record"];
    assert!(large["decoded_bytes"].as_u64().unwrap() > 128 * 1024);
}

/// Reads the `data` list of every record of a decoded `voxels_recording` text (v3: one flow list
/// at indent 6) and returns the sha256 of each payload.
fn payload_hashes(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        let Some(rest) = line.strip_prefix("      data: [") else {
            continue;
        };
        let list = rest.strip_suffix(']').expect("flow list ends the line");
        let bytes: Vec<u8> = if list.is_empty() {
            Vec::new()
        } else {
            list.split(", ").map(|n| n.parse().unwrap()).collect()
        };
        out.push(hex::encode(Sha256::digest(&bytes)));
    }
    out
}

#[test]
fn voxels_payload_hashes_match_files() {
    let json = expected("voxels");
    let (session_name, session) = only_session(&json);
    let entry = &session["entries"]["voxels_recording"];
    let path = generated_dir()
        .join("voxels")
        .join(session_name)
        .join("voxels_recording.yaml.zst");
    let text =
        String::from_utf8(zstd::stream::decode_all(&std::fs::read(path).unwrap()[..]).unwrap())
            .unwrap();
    let want: Vec<String> = entry["payload_sha256"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert_eq!(
        want.len() as u64,
        entry["records_written"].as_u64().unwrap()
    );
    assert_eq!(payload_hashes(&text), want);
}

#[test]
fn long_session_size_in_range() {
    let tmp = tempfile::tempdir().unwrap();
    let session = write_long_session(tmp.path(), 0.1, 1, NameStyle::Underscore, false).unwrap();
    assert!(session.starts_with(tmp.path()));
    let total: u64 = tree(&session).values().map(|b| b.len() as u64).sum();
    let predicted = predicted_bytes(0.1);
    let (lo, hi) = (predicted as f64 * 0.9, predicted as f64 * 1.1);
    assert!(
        (lo..=hi).contains(&(total as f64)),
        "total {total} predicted {predicted}"
    );
}

#[test]
fn long_session_written_counts_match_the_files() {
    let tmp = tempfile::tempdir().unwrap();
    let (hours, seed) = (0.1, 3);
    let session =
        write_long_session(tmp.path(), hours, seed, NameStyle::Underscore, false).unwrap();
    let counts = long_session_written_counts(hours, seed);
    assert_eq!(counts.len(), model().len(), "one count per entry");
    let mut total = 0;
    for entry in model() {
        for file in [
            format!("{}.yaml", entry.name),
            format!("{}.backup.yaml", entry.name),
        ] {
            let text = std::fs::read_to_string(session.join(&file)).unwrap();
            let found = text
                .lines()
                .filter(|l| l.starts_with("  - timestamp: "))
                .count();
            assert_eq!(found as u64, counts[&entry.name], "{file}");
        }
        total += counts[&entry.name];
    }
    assert!(total > 100, "the test must cover real records: {total}");
}

#[test]
fn long_session_replaces_a_previous_session_in_the_same_root() {
    let reused = tempfile::tempdir().unwrap();
    write_long_session(reused.path(), 0.02, 1, NameStyle::Underscore, false).unwrap();
    write_long_session(reused.path(), 0.02, 2, NameStyle::Underscore, true).unwrap();
    let fresh = tempfile::tempdir().unwrap();
    write_long_session(fresh.path(), 0.02, 2, NameStyle::Underscore, true).unwrap();
    let (a, b) = (tree(reused.path()), tree(fresh.path()));
    assert!(
        a.keys().eq(b.keys()),
        "a rerun must not leave files of the first run"
    );
    assert!(a == b);
}

#[test]
fn long_session_is_deterministic_and_compresses() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    write_long_session(a.path(), 0.02, 7, NameStyle::Underscore, true).unwrap();
    write_long_session(b.path(), 0.02, 7, NameStyle::Underscore, true).unwrap();
    let (ta, tb) = (tree(a.path()), tree(b.path()));
    assert!(ta == tb);
    assert!(ta.keys().any(|k| k.ends_with(".yaml.zst")));
    let c = tempfile::tempdir().unwrap();
    write_long_session(c.path(), 0.02, 8, NameStyle::Underscore, true).unwrap();
    assert!(tree(c.path()) != ta, "the seed changes the values");
}

#[test]
fn fixture_budget() {
    let files = tree(&generated_dir());
    let total: usize = files.values().map(Vec::len).sum();
    let largest = files.values().map(Vec::len).max().unwrap();
    assert!(total < 8_000_000, "generated fixtures: {total} bytes");
    assert!(largest < 1_000_000, "largest file: {largest} bytes");
}

#[test]
fn expected_files_list_matches_disk() {
    for case in case_names() {
        let json = expected(case);
        assert_eq!(json["case"], *case);
        assert_eq!(json["generator_version"], 1);
        for (name, s) in json["sessions"].as_object().unwrap() {
            if s["kind"] != "dir" {
                continue;
            }
            let dir = generated_dir().join(case).join(name);
            let on_disk = tree(&dir);
            let listed: Vec<(String, u64)> = s["files"]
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
            let real: Vec<(String, u64)> = on_disk
                .iter()
                .filter(|(p, _)| !p.ends_with('/'))
                .map(|(p, b)| (p.clone(), b.len() as u64))
                .collect();
            assert_eq!(listed, real, "{case}/{name}");
        }
    }
}

#[test]
fn archive_members_match_expected_files() {
    let json = expected("archives");
    let mut checked = 0;
    for (name, s) in json["sessions"].as_object().unwrap() {
        if s["kind"] != "tar_xz" || !name.ends_with(".tar.xz") {
            continue;
        }
        let file = std::fs::File::open(generated_dir().join("archives").join(name)).unwrap();
        let mut archive = tar::Archive::new(xz2::read::XzDecoder::new(file));
        let mut members = Vec::new();
        let mut top = String::new();
        for entry in archive.entries().unwrap() {
            let mut entry = entry.unwrap();
            let path = entry.path().unwrap().display().to_string();
            if entry.header().entry_type().is_dir() {
                top = path.trim_end_matches('/').to_string();
                continue;
            }
            let rel = path.strip_prefix(&format!("{top}/")).unwrap().to_string();
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            members.push((rel, bytes.len() as u64));
        }
        let listed: Vec<(String, u64)> = s["files"]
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
        assert_eq!(listed, members, "{name}");
        assert_eq!(s["top_dir"], top, "{name}");
        checked += 1;
    }
    assert_eq!(checked, 3, "S0, S1 and S5");
    // One entry path above 100 bytes inside S0.
    let (_, s0) = json["sessions"]
        .as_object()
        .unwrap()
        .iter()
        .find(|(n, _)| n.starts_with("00000000000000000000_"))
        .unwrap();
    assert!(
        s0["files"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| 41 + f["path"].as_str().unwrap().len() > 100)
    );
}

#[test]
fn archives_listing_flags() {
    let json = expected("archives");
    let sessions = json["sessions"].as_object().unwrap();
    let flag = |suffix: &str| -> Vec<(&String, &Value)> {
        sessions
            .iter()
            .filter(|(n, _)| n.ends_with(suffix))
            .collect()
    };
    assert!(
        flag(".tar.xz.partial")
            .iter()
            .all(|(_, s)| s["listed"] == false)
    );
    assert!(flag(".deleting").iter().all(|(_, s)| s["listed"] == false));
    let listed: Vec<_> = sessions
        .iter()
        .filter(|(_, s)| s["listed"] == true)
        .collect();
    assert_eq!(listed.len(), 4, "S0, S1 (archive), S4, S5");
    let s1 = sessions
        .iter()
        .find(|(n, _)| n.starts_with("00000000000000000001_") && n.ends_with(".tar.xz"))
        .unwrap()
        .1;
    assert_eq!(
        s1["source_warnings"],
        serde_json::json!(["leftover_directory"])
    );
    // the leftover directory next to it is not listed
    assert!(
        sessions
            .iter()
            .any(|(n, s)| n.starts_with("00000000000000000001_")
                && !n.contains(".tar")
                && s["kind"] == "dir"
                && s["listed"] == false)
    );
}

#[test]
fn backups_picks() {
    let json = expected("backups");
    let (_, session) = only_session(&json);
    let e = &session["entries"];
    let pick = |n: &str| {
        (
            e[n]["picked"].as_str().unwrap().to_string(),
            e[n]["picked_role"].as_str().unwrap().to_string(),
            e[n]["pick_reason"].as_str().unwrap().to_string(),
        )
    };
    let t = |a: &str, b: &str, c: &str| (a.to_string(), b.to_string(), c.to_string());
    assert_eq!(
        pick("main_missing"),
        t("main_missing.backup.yaml", "backup", "main_missing")
    );
    assert_eq!(
        pick("main_shorter"),
        t("main_shorter.backup.yaml", "backup", "main_shorter")
    );
    assert_eq!(
        pick("main_empty"),
        t("main_empty.backup.yaml", "backup", "main_shorter")
    );
    assert_eq!(
        pick("backup_missing"),
        t("backup_missing.yaml", "main", "main")
    );
    assert_eq!(pick("main_longer"), t("main_longer.yaml", "main", "main"));
    assert_eq!(pick("equal"), t("equal.yaml", "main", "main"));
    assert_eq!(
        pick("plain_and_zst"),
        t("plain_and_zst.yaml.zst", "main", "plain_and_zst")
    );
}

#[test]
fn plain_record_counts_match_files() {
    // A reference count of `  - timestamp:` lines against records_read for every plain picked
    // file: complete records only, plus one more line when a cut record is present.
    for case in case_names() {
        let json = expected(case);
        for (session, s) in json["sessions"].as_object().unwrap() {
            if s["kind"] != "dir" {
                continue;
            }
            for (entry, e) in s["entries"].as_object().unwrap() {
                let picked = e["picked"].as_str().unwrap();
                if picked.ends_with(".zst") || e["format"].is_null() {
                    continue;
                }
                let text =
                    std::fs::read_to_string(generated_dir().join(case).join(session).join(picked))
                        .unwrap();
                let lines = text
                    .lines()
                    .filter(|l| l.starts_with("  - timestamp: "))
                    .count() as u64;
                let read = e["records_read"].as_u64().unwrap();
                let cut = u64::from(e["cut_tail"] == true);
                if e["records_kept"] == e["records_read"] {
                    // Records that stream through the emitter with a message of their own (the
                    // failed deserialization record) are still `  - timestamp:` lines.
                    assert_eq!(lines, read + cut, "{case}/{session}/{entry}");
                }
                let written = e["records_written"].as_u64().unwrap();
                assert!(read <= written, "{case}/{entry}");
            }
        }
    }
}

#[test]
fn timing_expectations() {
    let json = expected("timing");
    let (_, session) = only_session(&json);
    let e = &session["entries"];
    let class = |n: &str| {
        let t = &e[n]["expected_timing"];
        (
            t["class"].as_str().unwrap().to_string(),
            t["decided_by"].as_str().unwrap().to_string(),
            t["median_interval_s"].as_f64(),
        )
    };
    let near = |v: Option<f64>, want: f64| (v.unwrap() - want).abs() < 0.06;
    let (c, d, m) = class("robot_pose");
    assert_eq!((c.as_str(), d.as_str()), ("periodic", "semantics"));
    assert!(near(m, 1.0));
    for (n, secs) in [
        ("ping_2_4_ghz", 1.0),
        ("ping_5_ghz", 1.0),
        ("vesc2_current", 0.5),
        ("machine_resources", 3.0),
        ("vesc1_temperature", 10.0),
        ("vesc1_current", 0.5),
    ] {
        let (c, d, m) = class(n);
        assert_eq!((c.as_str(), d.as_str()), ("periodic", "data"), "{n}");
        assert!(near(m, secs), "{n}: {m:?}");
    }
    for n in ["autonomy_manager_state", "errors_counter"] {
        let (c, d, m) = class(n);
        assert_eq!((c.as_str(), d.as_str()), ("on_change", "semantics"), "{n}");
        assert!(m.is_none(), "{n}");
    }
    // irregular, but the value never changes: periodic by the data rule
    let (c, d, m) = class("vesc3_velocity");
    assert_eq!((c.as_str(), d.as_str()), ("periodic", "data"));
    assert!(near(m, 0.2));
    assert_eq!(e["ping_5_ghz"]["expected_timing"]["backwards_steps"], 1);
    assert_eq!(e["vesc1_current"]["expected_timing"]["backwards_steps"], 0);
}

#[test]
fn drive_short_v3_story() {
    // The e2e case of M2.21 (frontend/e2e/v01-debug-drive.spec.ts): its step expectations depend
    // on these counts and times.
    const S: i64 = 1_000_000_000;
    let json = expected("drive_short_v3");
    let (name, session) = only_session(&json);
    assert_eq!(name, "00000000000000000001_2026-11-29_11_00_00");
    let e = &session["entries"];
    let start = e["vesc1_current"]["start_ns"].as_i64().unwrap();
    // 2026-11-29 11:00:00 local time, UTC+1, plus the sub tick offset of the case
    let local_11 = 1_795_946_400 * S;
    assert!((local_11..local_11 + S / 10).contains(&start), "{start}");
    for (entry, count) in [
        ("vesc1_current", 1201),
        ("vesc1_temperature", 61),
        ("autonomy_manager_state", 4),
        ("errors_counter", 2),
        ("robot_pose", 601),
        ("rover_can_driver_devices_status", 201),
        ("path_planner_cancel_path", 0),
    ] {
        assert_eq!(e[entry]["records_read"], count, "{entry}");
        assert_eq!(e[entry]["start_ns"].as_i64(), Some(start), "{entry}");
        assert!(
            e[entry]["picked"].as_str().unwrap().ends_with(".yaml"),
            "{entry}"
        );
        assert_eq!(e[entry]["format"], "rdm-yaml-v3", "{entry}");
    }
    let first = |n: &str| e[n]["first_recv_ns"].as_i64().unwrap() - start;
    let last = |n: &str| e[n]["last_recv_ns"].as_i64().unwrap() - start;
    assert_eq!(
        (first("vesc1_current"), last("vesc1_current")),
        (0, 600 * S)
    );
    assert_eq!(first("autonomy_manager_state"), 30 * S);
    assert_eq!(last("autonomy_manager_state"), 540 * S);
    assert_eq!(
        (first("errors_counter"), last("errors_counter")),
        (0, 180 * S)
    );

    let dir = generated_dir().join("drive_short_v3").join(name);
    let read = |file: &str| std::fs::read_to_string(dir.join(file)).unwrap();
    // records as (seconds after the start, message text)
    let records = |file: &str| -> Vec<(i64, String)> {
        let text = read(file);
        let mut out: Vec<(i64, String)> = Vec::new();
        for line in text.lines() {
            if let Some(t) = line.strip_prefix("  - timestamp: ") {
                let ns = t.parse::<i64>().unwrap() - start;
                assert_eq!(ns % (S / 10), 0, "{file}: on the 100 ms clock");
                out.push((ns / (S / 10), String::new()));
            } else if let Some(last) = out.last_mut() {
                last.1.push_str(line.trim());
                last.1.push(' ');
            }
        }
        out
    };
    let current = records("vesc1_current.yaml");
    let spikes: Vec<_> = current
        .iter()
        .filter(|(_, m)| m != "message: data: 5.000000 ")
        .collect();
    assert_eq!(spikes.len(), 1, "one sample differs from 5.0 A");
    assert_eq!(*spikes[0], (3000, "message: data: 42.000000 ".to_string()));
    assert!(
        current.windows(2).all(|p| p[1].0 - p[0].0 == 5),
        "every 0.5 s"
    );
    let states: Vec<_> = records("autonomy_manager_state.yaml");
    let want: Vec<(i64, String)> = [(300, 1), (1800, 2), (2400, 1), (5400, 4)]
        .into_iter()
        .map(|(t, v)| (t, format!("message: state: {v} ")))
        .collect();
    assert_eq!(states, want, "EXECUTE, HALT, EXECUTE, FINISH");
    let errors: Vec<_> = records("errors_counter.yaml");
    let want: Vec<(i64, String)> = [(0, 0), (1800, 1)]
        .into_iter()
        .map(|(t, v)| (t, format!("message: data: {v} ")))
        .collect();
    assert_eq!(errors, want);
    let temps = records("vesc1_temperature.yaml");
    assert!(
        temps.windows(2).all(|p| p[1].0 - p[0].0 == 100),
        "every 10 s"
    );
    let can = read("rover_can_driver_devices_status.yaml");
    assert_eq!(can.matches("device_name: \"left_front\"").count(), 201);
    assert_eq!(can.matches("device_name: \"right_front\"").count(), 201);
    assert_eq!(can.matches("device_name:").count(), 402);
    let pose = read("robot_pose.yaml");
    let stamps = pose.lines().filter(|l| l.trim() == "stamp:").count();
    assert_eq!(stamps, 601, "header stamps");
    assert_eq!(
        read("path_planner_cancel_path.yaml")
            .matches("  - timestamp:")
            .count(),
        0
    );

    let total: usize = tree(&generated_dir().join("drive_short_v3"))
        .values()
        .map(Vec::len)
        .sum();
    assert!(total < 2_000_000, "drive_short_v3: {total} bytes");
}

/// Prints the `record_bytes` of every entry of the model, measured on a generated session. Run
/// `./dev cargo test -p rde-fixtures --test cases measure -- --ignored --nocapture` and copy the
/// numbers into `models/rover.toml` after a change of a template.
#[test]
#[ignore = "calibration helper, prints numbers"]
fn measure_record_bytes_of_the_model() {
    let tmp = tempfile::tempdir().unwrap();
    for (name, bytes) in rde_fixtures::long::measure_record_bytes(tmp.path(), 1.0, 1).unwrap() {
        println!("{name} {bytes:.1}");
    }
}
