//! The session manifest of format v4 (docs/data-formats.md, "Format v4").

use std::path::PathBuf;

use rde_fixtures::{ManifestEntrySpec, ManifestSpec, manifest_text};
use rde_formats::{
    DirSource, FormatError, ManifestEntry, open_source, parse_manifest, read_manifest,
};

fn generated(case: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/generated")
        .join(case)
}

const S1: &str = "00000000000000000001_2026-11-29_10_00_00";
const S2: &str = "00000000000000000002_2026-11-29_10_00_00.tar.xz";

/// The example of the format v4 reference (M4 plan), with the voxel entry next to it.
const REFERENCE: &str = r#"manifest:
  format_version: 4
  recorder_revision: "0000000"
  rover_hostname: "rover"
  start_time_utc: "2026-11-29T12:34:56.789Z"
  timezone: "Europe/Warsaw"
  utc_offset_s: 3600
  timer_period_s: 0.1
  entries:
    robot_pose:
      topic: "/robot_pose"
      type: "geometry_msgs/msg/PoseStamped"
      queue_size: 10
      reliable: false
      transient_local: false
      filter_period_s: 1.0
      last_message_only: false
      compress: 0
      sync_request_topic: ""
    r3v_voxels_recording:
      topic: "/r3v/voxels_recording"
      type: "r3v_interfaces/msg/VoxelMapUpdate"
      queue_size: 100
      reliable: true
      transient_local: false
      last_message_only: false
      compress: 3
      sync_request_topic: "/r3v_voxelizer/recording/request_full_sync"
"#;

fn corrupt_reason(text: &str) -> String {
    match parse_manifest(text.as_bytes()) {
        Err(FormatError::Corrupt { entry, reason }) => {
            assert_eq!(entry, "manifest.yaml");
            reason
        }
        other => panic!("not corrupt: {other:?}"),
    }
}

#[test]
fn manifest_parses_the_reference_example() {
    let m = parse_manifest(REFERENCE.as_bytes()).unwrap();
    assert_eq!(m.format_version, 4);
    assert_eq!(m.recorder_revision, "0000000");
    assert_eq!(m.rover_hostname, "rover");
    assert_eq!(
        m.start_time_utc
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "2026-11-29T12:34:56.789Z"
    );
    assert_eq!(m.timezone, "Europe/Warsaw");
    assert_eq!(m.utc_offset_s, 3600);
    assert_eq!(m.timer_period_s, 0.1);
    assert_eq!(m.entries.len(), 2);
    assert_eq!(
        m.entries[0],
        ManifestEntry {
            name: "robot_pose".into(),
            topic: "/robot_pose".into(),
            full_type: "geometry_msgs/msg/PoseStamped".into(),
            queue_size: 10,
            reliable: false,
            transient_local: false,
            filter_period_s: Some(1.0),
            last_message_only: false,
            compress: 0,
            sync_request_topic: None,
        }
    );
    assert_eq!(m.entries[1].filter_period_s, None);
    assert!(m.entries[1].reliable);
    assert_eq!(m.entries[1].queue_size, 100);
    assert_eq!(m.entries[1].compress, 3);
}

#[test]
fn manifest_empty_sync_request_topic_is_none() {
    let m = parse_manifest(REFERENCE.as_bytes()).unwrap();
    assert_eq!(m.entries[0].sync_request_topic, None);
    assert_eq!(
        m.entries[1].sync_request_topic.as_deref(),
        Some("/r3v_voxelizer/recording/request_full_sync")
    );
}

#[test]
fn no_manifest_returns_none() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.yaml"), "data:\n").unwrap();
    let source = DirSource::open(dir.path()).unwrap();
    assert_eq!(read_manifest(&source).unwrap(), None);
}

#[test]
fn manifest_version_5_is_unknown_format() {
    // a later version may have another layout: the version alone decides
    let text = "manifest:\n  format_version: 5\n  something: else\n";
    match parse_manifest(text.as_bytes()) {
        Err(FormatError::UnknownFormat { entry }) => assert_eq!(entry, "manifest.yaml"),
        other => panic!("{other:?}"),
    }
    assert!(corrupt_reason("manifest:\n  format_version: 3\n").contains("format_version 3"));
}

#[test]
fn corrupt_manifest_returns_corrupt() {
    let source = DirSource::open(&generated("rdm_v4_manifest_corrupt").join(S1)).unwrap();
    assert!(matches!(
        read_manifest(&source),
        Err(FormatError::Corrupt { .. })
    ));
    for text in [
        "",
        "data:\n  start_timestamp: 1\n",
        "manifest:\n  format_version: 4\n",
        &REFERENCE.replace("queue_size: 10\n", "queue_size: many\n"),
        &REFERENCE.replace("2026-11-29T12:34:56.789Z", "yesterday"),
    ] {
        assert!(!corrupt_reason(text).is_empty(), "{text}");
    }
    assert!(matches!(
        parse_manifest(b"manifest: \xff\xfe"),
        Err(FormatError::Corrupt { .. })
    ));
}

#[test]
fn manifest_is_the_same_in_a_dir_and_an_archive() {
    let dir = generated("rdm_v4_manifest");
    let from_dir = read_manifest(open_source(&dir.join(S1)).unwrap().as_ref()).unwrap();
    let from_archive = read_manifest(open_source(&dir.join(S2)).unwrap().as_ref()).unwrap();
    assert_eq!(from_dir, from_archive);
    let names: Vec<String> = from_dir
        .unwrap()
        .entries
        .into_iter()
        .map(|e| e.name)
        .collect();
    assert_eq!(names, ["joint_states", "robot_pose", "subsystems_status"]);
}

/// The recorder writes a plain key for any name of letters, digits, `_` and `-`, so a key can
/// look like another YAML scalar. Strings carry every escape of format v4, and keys this version
/// does not know are left for later ones.
#[test]
fn manifest_keys_and_strings_round_trip() {
    let entry = |name: &str| ManifestEntrySpec {
        name: name.to_string(),
        topic: "/a \"b\"\\\n\t\u{1}\u{85}\u{2028}\u{2029}\u{17c}".to_string(),
        full_type: "std_msgs/msg/Bool".to_string(),
        queue_size: 1,
        reliable: true,
        transient_local: true,
        filter_period_s: Some(1e-7),
        last_message_only: true,
        compress: 19,
        sync_request_topic: String::new(),
    };
    let names = ["true", "null", "0123", "1e5", "-", "with space", "a: b"];
    let spec = ManifestSpec {
        format_version: 4,
        recorder_revision: "unknown".to_string(),
        rover_hostname: String::new(),
        start_time_utc: "2026-11-29T09:00:00.000Z".to_string(),
        timezone: "UTC".to_string(),
        utc_offset_s: -3600,
        timer_period_s: 0.1,
        entries: names.iter().map(|n| entry(n)).collect(),
    };
    let m = parse_manifest(manifest_text(&spec).as_bytes()).unwrap();
    let read: Vec<&str> = m.entries.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(read, names);
    assert_eq!(m.entries[0].topic, spec.entries[0].topic);
    assert_eq!(m.entries[0].filter_period_s, Some(1e-7));
    assert_eq!(m.utc_offset_s, -3600);

    let none = manifest_text(&ManifestSpec {
        entries: Vec::new(),
        ..spec
    });
    assert!(parse_manifest(none.as_bytes()).unwrap().entries.is_empty());

    let more = REFERENCE.replace("  utc_offset_s", "  new_key: [1, 2]\n  utc_offset_s");
    assert_eq!(parse_manifest(more.as_bytes()).unwrap().entries.len(), 2);
}
