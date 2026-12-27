//! Semantics rules: units, roles, timing rules and heuristics.

use std::path::{Path, PathBuf};

use rde_schema::{DerivedKind, Role, SchemaError, Semantics, TimingRule};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn semantics_dir() -> PathBuf {
    repo_root().join("schemas/semantics")
}

fn sem() -> Semantics {
    Semantics::load(&semantics_dir()).unwrap()
}

const DEG_C: &str = "\u{00b0}C";

#[test]
fn type_rule_units_roles() {
    let s = sem();
    let x = s.field(Some("geometry_msgs/PoseStamped"), "pose.position.x");
    assert_eq!(x.unit.as_deref(), Some("m"));
    assert_eq!(x.role, Some(Role::PositionX));
    let o = s.field(Some("geometry_msgs/PoseStamped"), "pose.orientation");
    assert_eq!(o.role, Some(Role::Orientation));
}

#[test]
fn heuristics() {
    let s = sem();
    assert_eq!(s.field(None, "signal_dbm").unit.as_deref(), Some("dBm"));
    assert_eq!(
        s.field(None, "tx_rate_mbps").unit.as_deref(),
        Some("Mbit/s")
    );
    assert_eq!(
        s.field(None, "tx_throughput_bps").unit.as_deref(),
        Some("bit/s")
    );
    assert_eq!(
        s.field(None, "cpu_temperature").unit.as_deref(),
        Some(DEG_C)
    );
    assert_eq!(s.field(None, "foo").unit, None);
    // Only the last path segment counts.
    assert_eq!(s.field(None, "a_dbm.foo").unit, None);
    assert_eq!(s.field(None, "x.signal_dbm").unit.as_deref(), Some("dBm"));
}

#[test]
fn entry_rules_override_type_rules() {
    let s = sem();
    let f32t = Some("std_msgs/Float32");
    assert_eq!(
        s.entry_field("vesc1_temperature", f32t, "data")
            .unit
            .as_deref(),
        Some(DEG_C)
    );
    assert_eq!(
        s.entry_field("ping_2_4_ghz", f32t, "data").unit.as_deref(),
        Some("ms")
    );
    assert_eq!(
        s.entry_field("errors_counter", Some("std_msgs/UInt16"), "data")
            .role,
        Some(Role::Counter)
    );
    assert_eq!(
        s.entry_field("vesc3_current", f32t, "data").unit.as_deref(),
        Some("A")
    );
    assert_eq!(
        s.entry_field("errors_counter", Some("std_msgs/UInt16"), "data")
            .label
            .as_deref(),
        Some("Errors")
    );
    assert_eq!(
        s.entry_field("vesc1_input_voltage", Some("std_msgs/Float64"), "data")
            .unit
            .as_deref(),
        Some("V")
    );
    assert_eq!(
        s.entry_field("camera_enabled", Some("std_msgs/Bool"), "data")
            .role,
        Some(Role::State)
    );
}

#[test]
fn entry_name_heuristic_only_for_data() {
    let s = sem();
    // No rule for this entry: the entry name decides for a `data` path, nothing else does.
    assert_eq!(
        s.entry_field("board_temperature", Some("std_msgs/Float32"), "data")
            .unit
            .as_deref(),
        Some(DEG_C)
    );
    assert_eq!(
        s.entry_field("board_temperature", Some("std_msgs/Float32"), "other")
            .unit,
        None
    );
}

#[test]
fn entry_rule_falls_back_to_type_rule_per_attribute() {
    let s = sem();
    // The entry rule gives the unit, the type rule gives the role.
    let f = s.entry_field(
        "robot_pose",
        Some("geometry_msgs/PoseStamped"),
        "pose.position.x",
    );
    assert_eq!(f.unit.as_deref(), Some("m"));
    assert_eq!(f.role, Some(Role::PositionX));
}

#[test]
fn timing_rule_latched() {
    let s = sem();
    assert_eq!(
        s.timing_rule("autonomy_manager_state"),
        Some(TimingRule::OnChange)
    );
    assert_eq!(s.timing_rule("vesc1_current"), None);
}

#[test]
fn robot_pose_is_periodic_by_rule() {
    assert_eq!(sem().timing_rule("robot_pose"), Some(TimingRule::Periodic));
}

#[test]
fn generated_and_hand_written_merge_per_attribute() {
    let s = sem();
    assert_eq!(
        s.entry_type_hint("robot_pose"),
        Some("geometry_msgs/PoseStamped")
    );
    assert_eq!(s.timing_rule("robot_pose"), Some(TimingRule::Periodic));
}

#[test]
fn entry_type_hint_from_core_config() {
    assert_eq!(
        sem().entry_type_hint("errors_counter"),
        Some("std_msgs/UInt16")
    );
    assert_eq!(sem().entry_type_hint("no_such_entry"), None);
}

#[test]
fn voxel_role() {
    let f = sem().field(Some("r3v_interfaces/VoxelMapUpdate"), "data");
    assert_eq!(f.role, Some(Role::VoxelStream));
    let r = sem().field(Some("r3v_interfaces/VoxelMapUpdate"), "resolution");
    assert_eq!(r.unit.as_deref(), Some("m"));
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn state_role_for_enums() {
    let f = sem().field(Some("scorpio_interfaces/AutonomyManagerState"), "state");
    assert_eq!(f.role, Some(Role::State));
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn other_named_rules() {
    let s = sem();
    assert_eq!(
        s.field(Some("sensor_msgs/JointState"), "name").role,
        Some(Role::JointState)
    );
    assert_eq!(
        s.field(Some("nav_msgs/Path"), "poses").role,
        Some(Role::Path)
    );
    let mr = Some("scorpio_interfaces/MachineResources");
    assert_eq!(s.field(mr, "cpu_percent").unit.as_deref(), Some("%"));
    assert_eq!(s.field(mr, "cpu_temp").unit.as_deref(), Some(DEG_C));
    let hb = Some("scorpio_interfaces/CbHeartbeatStatus");
    assert_eq!(s.field(hb, "restart_counter").role, Some(Role::Counter));
    assert_eq!(
        s.field(hb, "time_from_last_heartbeat").unit.as_deref(),
        Some("s")
    );
    let wc = s.entry_field("warnings_counter", Some("std_msgs/UInt16"), "data");
    assert_eq!(wc.role, Some(Role::Counter));
    assert_eq!(
        s.entry_field("ping_5_ghz", Some("std_msgs/Float32"), "data")
            .unit
            .as_deref(),
        Some("ms")
    );
}

#[test]
fn derived_for_pose() {
    let s = sem();
    let d = s.derived("geometry_msgs/PoseStamped");
    let names: Vec<&str> = d.iter().map(|x| x.name.as_str()).collect();
    assert_eq!(names, ["yaw", "pitch", "roll", "speed"]);
    for (i, kind) in [
        DerivedKind::YawFromQuaternion,
        DerivedKind::PitchFromQuaternion,
        DerivedKind::RollFromQuaternion,
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(d[i].from, ["pose.orientation"]);
        assert_eq!(d[i].unit.as_deref(), Some("rad"));
        assert_eq!(d[i].kind, kind);
    }
    assert_eq!(d[3].from, ["pose.position"]);
    assert_eq!(d[3].kind, DerivedKind::SpeedFromPosition);
    assert_eq!(d[3].unit.as_deref(), Some("m/s"));
    assert!(s.derived("std_msgs/Float32").is_empty());
}

fn write_dir(files: &[(&str, &str)]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    for (name, text) in files {
        std::fs::write(dir.path().join(name), text).unwrap();
    }
    dir
}

#[test]
fn unknown_role_is_error() {
    let dir = write_dir(&[(
        "a.yaml",
        "# test\ntypes:\n  std_msgs/Float32:\n    fields:\n      data: { role: bogus }\n",
    )]);
    match Semantics::load(dir.path()) {
        Err(SchemaError::Semantics { file, reason }) => {
            assert!(file.contains("a.yaml"), "{file}");
            assert!(reason.contains("bogus"), "{reason}");
        }
        other => panic!("expected Semantics error, got {other:?}"),
    }
}

#[test]
fn unknown_key_is_error() {
    let dir = write_dir(&[("a.yaml", "# t\nentries:\n  x:\n    timng: periodic\n")]);
    assert!(matches!(
        Semantics::load(dir.path()),
        Err(SchemaError::Semantics { .. })
    ));
}

#[test]
fn same_key_in_two_hand_written_files_is_error() {
    let a = "# a\nentries:\n  foo: { timing: periodic }\n";
    let b = "# b\nentries:\n  foo: { timing: on_change }\n";
    let dir = write_dir(&[("a.yaml", a), ("b.yaml", b)]);
    match Semantics::load(dir.path()) {
        Err(SchemaError::Semantics { reason, .. }) => {
            assert!(reason.contains("also defined"), "{reason}")
        }
        other => panic!("expected Semantics error, got {other:?}"),
    }
    let t = "# t\ntypes:\n  std_msgs/Float32:\n    fields: {}\n";
    let dir = write_dir(&[("a.yaml", t), ("b.yaml", t)]);
    assert!(matches!(
        Semantics::load(dir.path()),
        Err(SchemaError::Semantics { .. })
    ));
}

#[test]
fn two_globs_matching_one_entry_is_error() {
    let a = "# a\nentries:\n  vesc*_current: { fields: { data: { unit: A } } }\n";
    let b = "# b\nentries:\n  \"*_current\": { fields: { data: { unit: mA } } }\n  vesc1_current: { timing: periodic }\n";
    let dir = write_dir(&[("a.yaml", a), ("b.yaml", b)]);
    match Semantics::load(dir.path()) {
        Err(SchemaError::Semantics { reason, .. }) => {
            assert!(reason.contains("both match"), "{reason}")
        }
        other => panic!("expected Semantics error, got {other:?}"),
    }
}

#[test]
fn exact_beats_glob_and_hand_written_beats_generated() {
    let generated =
        "# g\nentries:\n  vesc1_current: { type: std_msgs/Float32, timing: on_change }\n";
    let hand = "# h\nentries:\n  \"vesc*\": { timing: periodic, fields: { data: { unit: A, label: Glob } } }\n  vesc1_current: { fields: { data: { unit: mA } } }\n";
    let dir = write_dir(&[("core.generated.yaml", generated), ("h.yaml", hand)]);
    let s = Semantics::load(dir.path()).unwrap();
    let f32t = Some("std_msgs/Float32");
    // Exact beats glob for the unit, the glob still supplies the label (per attribute).
    let f = s.entry_field("vesc1_current", f32t, "data");
    assert_eq!(f.unit.as_deref(), Some("mA"));
    assert_eq!(f.label.as_deref(), Some("Glob"));
    // Hand written glob beats generated for timing; the type hint stays from the generated file.
    assert_eq!(s.timing_rule("vesc1_current"), Some(TimingRule::Periodic));
    assert_eq!(s.entry_type_hint("vesc1_current"), Some("std_msgs/Float32"));
    // Another entry matched by the glob only.
    assert_eq!(
        s.entry_field("vesc9_x", f32t, "data").unit.as_deref(),
        Some("A")
    );
}

#[test]
fn glob_classes_and_escaped_star_follow_globset() {
    let text = "# t\nentries:\n  \"ping_[0-9]_x\": { fields: { data: { unit: ms } } }\n  \"a[*]b\": { fields: { data: { unit: V } } }\n";
    let dir = write_dir(&[("a.yaml", text)]);
    let s = Semantics::load(dir.path()).unwrap();
    let u = |e: &str| s.entry_field(e, None, "data").unit;
    assert_eq!(u("ping_3_x").as_deref(), Some("ms"));
    assert_eq!(u("ping_33_x"), None);
    assert_eq!(u("a*b").as_deref(), Some("V"));
    assert_eq!(u("aXb"), None);
}

#[test]
fn bad_glob_is_error_naming_file_and_key() {
    let dir = write_dir(&[(
        "a.yaml",
        "# t\nentries:\n  \"vesc[\": { timing: periodic }\n",
    )]);
    match Semantics::load(dir.path()) {
        Err(SchemaError::Semantics { file, reason }) => {
            assert!(file.contains("a.yaml"), "{file}");
            assert!(reason.contains("vesc["), "{reason}");
        }
        other => panic!("expected Semantics error, got {other:?}"),
    }
}

#[test]
fn every_semantics_file_starts_with_a_comment() {
    let mut n = 0;
    for e in std::fs::read_dir(semantics_dir()).unwrap() {
        let p = e.unwrap().path();
        if p.extension().is_some_and(|x| x == "yaml") {
            let text = std::fs::read_to_string(&p).unwrap();
            assert!(
                text.starts_with('#'),
                "{} has no leading comment",
                p.display()
            );
            n += 1;
        }
    }
    assert!(n >= 6, "only {n} files");
}

#[test]
fn unit_spellings_are_canonical() {
    for e in std::fs::read_dir(semantics_dir()).unwrap() {
        let p = e.unwrap().path();
        if p.extension().is_some_and(|x| x == "yaml") {
            let text = std::fs::read_to_string(&p).unwrap();
            for bad in ["degC", "unit: C ", "unit: C}", "unit: deg ", "unit: deg}"] {
                assert!(!text.contains(bad), "{} contains {bad}", p.display());
            }
        }
    }
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn element_key_is_read_from_the_type() {
    let s = sem();
    assert_eq!(
        s.element_key("scorpio_interfaces/CbHeartbeatStatus"),
        Some("device_name")
    );
    assert_eq!(s.element_key("geometry_msgs/PoseStamped"), None);
    assert_eq!(s.element_key("no_such/Type"), None);
}
