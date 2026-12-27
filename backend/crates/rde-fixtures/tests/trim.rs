//! `trim_session`: real session files cut at record boundaries.

use std::fs;
use std::path::Path;

use rde_fixtures::trim::trim_session;
use rde_fixtures::{Compression, EntrySpec, FormatVersion, Val, header, record, write_entry};

const START: i64 = 1786186681595298174;
const SECOND: i64 = 1_000_000_000;

fn spec(name: &str, compression: Compression) -> EntrySpec {
    EntrySpec {
        name: name.to_string(),
        version: FormatVersion::V3,
        type_name: Some("Float64".to_string()),
        start_ns: START,
        compression,
        last_only: false,
    }
}

/// `n` records, record `i` received `i` seconds after the start.
fn records(n: usize) -> Vec<(i64, Val)> {
    (0..n)
        .map(|i| {
            let value = Val::Msg(vec![("data".to_string(), Val::Float(i as f64))]);
            (START + i as i64 * SECOND, value)
        })
        .collect()
}

/// The text of the file for the first `n` of `recs`.
fn prefix_text(spec: &EntrySpec, recs: &[(i64, Val)], n: usize) -> String {
    let mut text = header(spec.version, spec.start_ns, spec.type_name.as_deref());
    for (t, v) in &recs[..n] {
        text += &record(spec.version, *t, v);
    }
    text
}

fn read(dir: &Path, name: &str) -> Vec<u8> {
    fs::read(dir.join(name)).unwrap()
}

#[test]
fn trim_cuts_at_record_boundary() {
    let tmp = tempfile::tempdir().unwrap();
    let (input, output) = (tmp.path().join("in"), tmp.path().join("out"));
    let s = spec("vesc1_velocity", Compression::Plain);
    let recs = records(60);
    write_entry(&input, &s, &recs, true).unwrap();

    let summary = trim_session(&input, &output, 10.0).unwrap();

    // Records at 0..=10 s are kept (11 of them); the record at 11 s starts the cut.
    let expected = prefix_text(&s, &recs, 11);
    let got = read(&output, "vesc1_velocity.yaml");
    assert_eq!(String::from_utf8(got.clone()).unwrap(), expected);
    assert!(got.ends_with(b"\n"));
    let file = summary
        .files
        .iter()
        .find(|f| f.name == "vesc1_velocity.yaml")
        .unwrap();
    assert_eq!(file.records_in, 60);
    assert_eq!(file.records_kept, 11);
    assert_eq!(file.bytes_out, expected.len() as u64);
    assert_eq!(file.start_ns, Some(START));
    assert_eq!(file.type_name.as_deref(), Some("Float64"));
    assert_eq!(file.first_recv_ns, Some(START));
    assert_eq!(file.last_recv_ns, Some(START + 10 * SECOND));
}

#[test]
fn trim_keeps_everything_within_the_window() {
    let tmp = tempfile::tempdir().unwrap();
    let (input, output) = (tmp.path().join("in"), tmp.path().join("out"));
    let s = spec("vesc1_velocity", Compression::Plain);
    write_entry(&input, &s, &records(5), true).unwrap();

    let summary = trim_session(&input, &output, 1e9).unwrap();

    assert_eq!(
        read(&output, "vesc1_velocity.yaml"),
        read(&input, "vesc1_velocity.yaml")
    );
    assert_eq!(summary.files[0].records_kept, 5);
}

#[test]
fn trim_keeps_header_only_files() {
    let tmp = tempfile::tempdir().unwrap();
    let (input, output) = (tmp.path().join("in"), tmp.path().join("out"));
    // A v1 header (no `type:` line) is 57 bytes, as in the real header only files.
    let s = EntrySpec {
        version: FormatVersion::V1,
        type_name: None,
        ..spec("birds_eye_enabled", Compression::Plain)
    };
    write_entry(&input, &s, &[], true).unwrap();
    assert_eq!(read(&input, "birds_eye_enabled.yaml").len(), 57);

    let summary = trim_session(&input, &output, 10.0).unwrap();

    assert_eq!(read(&output, "birds_eye_enabled.yaml").len(), 57);
    assert_eq!(
        read(&output, "birds_eye_enabled.yaml"),
        read(&input, "birds_eye_enabled.yaml")
    );
    let file = &summary.files[0];
    assert_eq!((file.records_in, file.records_kept), (0, 0));
    assert_eq!((file.first_recv_ns, file.last_recv_ns), (None, None));
}

#[test]
fn trim_keeps_twins_identical() {
    let tmp = tempfile::tempdir().unwrap();
    let (input, output) = (tmp.path().join("in"), tmp.path().join("out"));
    let s = spec("vesc1_velocity", Compression::Plain);
    write_entry(&input, &s, &records(60), true).unwrap();

    trim_session(&input, &output, 10.0).unwrap();

    assert_eq!(
        read(&output, "vesc1_velocity.yaml"),
        read(&output, "vesc1_velocity.backup.yaml")
    );
}

#[test]
fn trim_trims_twins_independently() {
    let tmp = tempfile::tempdir().unwrap();
    let (input, output) = (tmp.path().join("in"), tmp.path().join("out"));
    let s = spec("vesc1_velocity", Compression::Plain);
    let recs = records(60);
    write_entry(&input, &s, &recs, true).unwrap();
    // The backup stops after 5 records (as after a crash of one stream).
    fs::write(
        input.join("vesc1_velocity.backup.yaml"),
        prefix_text(&s, &recs, 5),
    )
    .unwrap();

    trim_session(&input, &output, 10.0).unwrap();

    assert_eq!(
        String::from_utf8(read(&output, "vesc1_velocity.yaml")).unwrap(),
        prefix_text(&s, &recs, 11)
    );
    assert_eq!(
        String::from_utf8(read(&output, "vesc1_velocity.backup.yaml")).unwrap(),
        prefix_text(&s, &recs, 5)
    );
}

#[test]
fn trim_refuses_zst() {
    let tmp = tempfile::tempdir().unwrap();
    let (input, output) = (tmp.path().join("in"), tmp.path().join("out"));
    let s = spec("vesc1_velocity", Compression::Zstd { level: 3 });
    write_entry(&input, &s, &records(3), true).unwrap();

    let error = trim_session(&input, &output, 10.0).unwrap_err();

    assert!(
        error.to_string().contains("trim reads plain .yaml only"),
        "{error:#}"
    );
}

// The committed real excerpts (task M0.8): fixtures/real/local-v1 and its expected.json.

fn real_dir() -> std::path::PathBuf {
    Path::new(env!("RDE_REAL_DATA")).to_path_buf()
}

fn real_expected_file() -> serde_json::Value {
    let text = fs::read_to_string(real_dir().join("local-v1.expected.json")).unwrap();
    serde_json::from_str(&text).unwrap()
}

#[test]
#[cfg_attr(
    not(has_real_data),
    ignore = "needs RDE_REAL_DATA, see docs/fixtures.md"
)]
fn real_excerpts_match_expected_json() {
    let computed = rde_fixtures::trim::real_expected(&real_dir().join("local-v1"), "local-v1");
    assert_eq!(computed.unwrap(), real_expected_file());
}

/// An entry of the real expected file has every key of a generated entry (null where only a
/// generator knows the value), so one struct can read both families.
#[test]
#[cfg_attr(
    not(has_real_data),
    ignore = "needs RDE_REAL_DATA, see docs/fixtures.md"
)]
fn real_expected_entries_have_the_generated_keys() {
    let generated: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../../fixtures/generated/v3_basic.expected.json"),
        )
        .unwrap(),
    )
    .unwrap();
    let keys = |file: &serde_json::Value| -> Vec<String> {
        let session = file["sessions"]
            .as_object()
            .unwrap()
            .values()
            .next()
            .unwrap();
        let entry = session["entries"]
            .as_object()
            .unwrap()
            .values()
            .next()
            .unwrap();
        let mut keys: Vec<String> = entry.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        keys
    };
    assert_eq!(keys(&real_expected_file()), keys(&generated));
}

#[test]
#[cfg_attr(
    not(has_real_data),
    ignore = "needs RDE_REAL_DATA, see docs/fixtures.md"
)]
fn real_excerpts_known_values() {
    let expected = real_expected_file();
    assert_eq!(
        expected["first_values"]["robot_pose"],
        serde_json::json!({
            "recv_ns": 1774131639924356571_i64,
            "pose.position.x": -0.006288,
            "header.frame_id": "map",
            "header.stamp.sec": 1774131639,
            "header.stamp.nanosec": 801467370,
            "start_ns": 1774131639824250210_i64,
        })
    );
    let sessions = expected["sessions"].as_object().unwrap();
    let names: Vec<&String> = sessions.keys().collect();
    assert_eq!(
        names,
        [
            "00000000000000000000_2026-03-21_23_20_39",
            "00000000000000000002_2026-03-31_20_58_00",
            "00000000000000000003_2026-08-08_12_58_01",
        ]
    );
    // Session 0 is cut at 90 s, so no receive time is later than that after the file start.
    for (_, entry) in sessions[names[0].as_str()]["entries"].as_object().unwrap() {
        if let (Some(start), Some(last)) =
            (entry["start_ns"].as_i64(), entry["last_recv_ns"].as_i64())
        {
            assert!(last - start <= 90 * SECOND, "{entry}");
        }
    }
    // Session 3 has `type:` lines and no records: v2 or v3 header only files, not v1.
    for (_, entry) in sessions[names[2].as_str()]["entries"].as_object().unwrap() {
        assert_eq!(entry["format"], "rdm-yaml-v3");
        assert_eq!(entry["records_read"], 0);
        assert!(entry["type_name"].is_string());
    }
    for name in &names {
        assert!(!name.contains(':'));
    }
}
