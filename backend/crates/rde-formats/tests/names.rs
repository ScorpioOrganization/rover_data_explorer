use chrono::NaiveDate;
use rde_formats::{EntryRole, classify_file, parse_session_name};

fn time(h: u32, m: u32, s: u32) -> chrono::NaiveDateTime {
    NaiveDate::from_ymd_opt(2026, 8, 8)
        .unwrap()
        .and_hms_opt(h, m, s)
        .unwrap()
}

#[test]
fn parse_name_with_colons() {
    assert_eq!(
        parse_session_name("00000000000000000003_2026-08-08_12:58:01"),
        Some((3, Some(time(12, 58, 1))))
    );
}

#[test]
fn parse_name_windows_replacements() {
    let expected = Some((3, Some(time(12, 58, 1))));
    for sep in ["_", "-", "%3A", "%3a", "\u{F03A}"] {
        let name = format!("00000000000000000003_2026-08-08_12{sep}58{sep}01");
        assert_eq!(parse_session_name(&name), expected, "separator {sep:?}");
    }
}

#[test]
fn parse_name_rejects_non_session() {
    assert_eq!(parse_session_name("notes"), None);
    assert_eq!(parse_session_name("_2026-08-08_12:58:01"), None);
    assert_eq!(parse_session_name("abc_2026"), None);
    assert_eq!(parse_session_name("0001_garbage"), Some((1, None)));
}

#[test]
fn classify_files() {
    assert_eq!(
        classify_file("robot_pose.yaml"),
        Some(("robot_pose".into(), EntryRole::Main, false))
    );
    assert_eq!(
        classify_file("robot_pose.backup.yaml.zst"),
        Some(("robot_pose".into(), EntryRole::Backup, true))
    );
    assert_eq!(
        classify_file("vesc1_current.yaml.zst"),
        Some(("vesc1_current".into(), EntryRole::Main, true))
    );
    assert_eq!(
        classify_file("robot_pose.backup.yaml"),
        Some(("robot_pose".into(), EntryRole::Backup, false))
    );
    assert_eq!(classify_file("readme.txt"), None);
}

#[test]
fn parse_name_with_impossible_time_has_no_start() {
    assert_eq!(
        parse_session_name("0005_2026-13-45_25:61:61"),
        Some((5, None))
    );
    assert_eq!(parse_session_name("0005_2026-08-08_12:58"), Some((5, None)));
}

/// `manifest` is a reserved entry name (format v4): no file of that name is a topic.
#[test]
fn classify_manifest_is_other() {
    for name in ["manifest.yaml", "manifest.yaml.zst", "manifest.backup.yaml"] {
        assert_eq!(classify_file(name), None, "{name}");
    }
    assert_eq!(
        classify_file("manifest_state.yaml"),
        Some(("manifest_state".into(), EntryRole::Main, false))
    );
}
