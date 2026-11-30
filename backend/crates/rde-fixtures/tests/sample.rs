//! The sample session of the app (`fixtures/sample/`, decision 0016): one committed archive that
//! equals a fresh run of the generator, has every topic of the first template set and a dead zone
//! on the 5 GHz link.

use std::io::Read;
use std::path::{Path, PathBuf};

use rde_fixtures::{NameStyle, case_names, write_case};
use serde_json::Value;

/// Topics every sample must hold, with at least one record each (the first template set).
const TOPICS: &[&str] = &[
    "robot_pose",
    "routerboard_base_link_2_4ghz",
    "routerboard_base_link_5ghz",
    "ping_2_4_ghz",
    "ping_5_ghz",
    "vesc1_current",
    "vesc2_current",
    "vesc3_current",
    "vesc4_current",
    "vesc1_temperature",
    "vesc2_temperature",
    "vesc3_temperature",
    "vesc4_temperature",
    "vesc1_velocity",
    "vesc2_velocity",
    "vesc3_velocity",
    "vesc4_velocity",
    "vesc1_input_voltage",
    "machine_resources",
    "joint_states",
    "rover_can_driver_devices_status",
    "autonomy_manager_state",
    "path_planner_state",
    "path_planner_path",
    "errors_counter",
    "warnings_counter",
    "birds_eye_enabled",
    "drillcam_enabled",
    "samplecam_enabled",
    "dualaxiscam_enabled",
    "mast_rear_enabled",
    "oak_enabled",
    "obrotowa_enabled",
    "manicam_enabled",
    "realsense_enabled",
    "vescs_enabled",
];

fn sample_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample")
}

fn committed_expected() -> Value {
    let path = sample_dir().join("../sample.expected.json");
    serde_json::from_slice(&std::fs::read(&path).unwrap_or_else(|e| panic!("{path:?}: {e}")))
        .unwrap()
}

/// The names of the files in `dir` (not the README), byte sorted.
fn data_files(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|n| n != "README.md")
        .collect();
    names.sort();
    names
}

/// The text of every file of the archive `archive`: (file name below the top dir, bytes).
fn unpack(archive: &Path) -> Vec<(String, Vec<u8>)> {
    let file = std::fs::File::open(archive).unwrap();
    let mut tar = tar::Archive::new(xz2::read::XzDecoder::new(file));
    let mut out = Vec::new();
    for entry in tar.entries().unwrap() {
        let mut entry = entry.unwrap();
        if entry.header().entry_type().is_dir() {
            continue;
        }
        let path = entry.path().unwrap().display().to_string();
        let name = path.split_once('/').unwrap().1.to_string();
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).unwrap();
        out.push((name, bytes));
    }
    out
}

/// The record text of the main file of `entry` (plain or zstd).
fn entry_text(files: &[(String, Vec<u8>)], entry: &str) -> String {
    let (name, bytes) = files
        .iter()
        .find(|(n, _)| n == &format!("{entry}.yaml") || n == &format!("{entry}.yaml.zst"))
        .unwrap_or_else(|| panic!("no file of {entry}"));
    let raw = if name.ends_with(".zst") {
        zstd::stream::decode_all(&bytes[..]).unwrap()
    } else {
        bytes.clone()
    };
    String::from_utf8(raw).unwrap()
}

#[test]
fn sample_is_one_archive_below_2mb() {
    let names = data_files(&sample_dir());
    assert_eq!(names.len(), 1, "fixtures/sample holds one file: {names:?}");
    assert!(names[0].ends_with(".tar.xz"), "{names:?}");
    let size = std::fs::metadata(sample_dir().join(&names[0]))
        .unwrap()
        .len();
    assert!(size < 2_000_000, "sample archive: {size} bytes");
}

#[test]
fn sample_is_outside_the_generated_cases() {
    assert!(!case_names().contains(&"sample"));
    assert!(rde_fixtures::cases::extra_case_names().contains(&"sample"));
}

#[test]
fn sample_is_current() {
    let fresh = tempfile::tempdir().unwrap();
    write_case("sample", fresh.path(), NameStyle::Underscore).unwrap();
    let hint = "regenerate with ./dev rde-fixtures generate --case sample --out ../fixtures";
    let fresh_names = data_files(&fresh.path().join("sample"));
    assert_eq!(fresh_names, data_files(&sample_dir()), "{hint}");
    for name in &fresh_names {
        let a = std::fs::read(fresh.path().join("sample").join(name)).unwrap();
        let b = std::fs::read(sample_dir().join(name)).unwrap();
        assert!(a == b, "{name} is stale: {hint}");
    }
    let json = std::fs::read(fresh.path().join("sample.expected.json")).unwrap();
    let committed = std::fs::read(sample_dir().join("../sample.expected.json")).unwrap();
    assert!(json == committed, "sample.expected.json is stale: {hint}");
}

#[test]
fn sample_has_template_topics() {
    let json = committed_expected();
    let sessions = json["sessions"].as_object().unwrap();
    assert_eq!(sessions.len(), 1);
    let (name, session) = sessions.iter().next().unwrap();
    assert_eq!(name, "00000000000000000000_2026-11-29_10_00_00.tar.xz");
    assert_eq!(session["listed"], true);
    for topic in TOPICS {
        let entry = &session["entries"][topic];
        assert!(
            entry["records_read"].as_u64().unwrap_or(0) > 0,
            "{topic} has no records"
        );
    }
}

#[test]
fn sample_covers_twenty_minutes_in_both_encodings() {
    let json = committed_expected();
    let (_, session) = json["sessions"].as_object().unwrap().iter().next().unwrap();
    let entry = &session["entries"]["robot_pose"];
    let first = entry["first_recv_ns"].as_i64().unwrap();
    let last = entry["last_recv_ns"].as_i64().unwrap();
    let seconds = (last - first) as f64 / 1e9;
    assert!(
        (1100.0..=1200.0).contains(&seconds),
        "robot_pose spans {seconds} s"
    );
    let files: Vec<&str> = session["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap())
        .collect();
    assert!(files.iter().any(|f| f.ends_with(".yaml.zst")));
    assert!(
        files
            .iter()
            .any(|f| f.ends_with(".yaml") && !f.contains("backup"))
    );
}

#[test]
fn sample_radio_has_dead_zone() {
    let name = &data_files(&sample_dir())[0];
    let files = unpack(&sample_dir().join(name));
    // (receive time in s, link_up) of every record, in file order
    let links = |entry: &str| -> Vec<(f64, bool)> {
        let text = entry_text(&files, entry);
        let mut out = Vec::new();
        let mut at = 0.0;
        for line in text.lines() {
            let line = line.trim();
            if let Some(t) = line.strip_prefix("- timestamp: ") {
                at = t.parse::<i64>().unwrap() as f64 / 1e9;
            } else if let Some(up) = line.strip_prefix("link_up: ") {
                out.push((at, up == "true"));
            }
        }
        out
    };
    // longest stretch of records with link_up false, in seconds from its first to its last record
    let longest_down = |records: &[(f64, bool)]| -> f64 {
        let mut best = 0.0f64;
        let mut from: Option<f64> = None;
        let mut last = 0.0;
        for &(t, up) in records {
            match (up, from) {
                (false, None) => from = Some(t),
                (true, Some(f)) => {
                    best = best.max(last - f);
                    from = None;
                }
                _ => {}
            }
            last = t;
        }
        if let Some(f) = from {
            best = best.max(last - f);
        }
        best
    };
    let five = links("routerboard_base_link_5ghz");
    assert!(five.len() > 100, "{} records", five.len());
    assert!(
        five.iter().any(|(_, up)| *up),
        "the link is up outside the dead zone"
    );
    let down = longest_down(&five);
    assert!(down >= 30.0, "5 GHz link down for {down} s");
    // the 2.4 GHz link keeps working there: it is the fallback the tutorial shows
    assert!(
        links("routerboard_base_link_2_4ghz")
            .iter()
            .all(|(_, up)| *up)
    );
}

#[test]
fn regenerating_keeps_the_readme() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("sample")).unwrap();
    std::fs::write(root.path().join("sample/README.md"), b"by hand\n").unwrap();
    write_case("sample", root.path(), NameStyle::Underscore).unwrap();
    assert_eq!(
        std::fs::read(root.path().join("sample/README.md")).unwrap(),
        b"by hand\n"
    );
}
