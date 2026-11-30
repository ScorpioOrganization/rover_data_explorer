use rde_model::{FieldRef, ModelError, PathSeg};

fn field(name: &str) -> PathSeg {
    PathSeg::Field(name.to_string())
}

#[test]
fn parse_and_display_roundtrip() {
    let r = FieldRef::parse("robot_pose.pose.position.x").unwrap();
    assert_eq!(r.entry, "robot_pose");
    assert_eq!(r.path, vec![field("pose"), field("position"), field("x")]);
    assert_eq!(r.to_string(), "robot_pose.pose.position.x");

    let r = FieldRef::parse("machine_resources.cpu_percent[0]").unwrap();
    assert_eq!(r.entry, "machine_resources");
    assert_eq!(r.path, vec![field("cpu_percent"), PathSeg::Index(0)]);
    assert_eq!(r.to_string(), "machine_resources.cpu_percent[0]");

    let input = "rover_can_driver_devices_status.data[].restart_counter";
    let r = FieldRef::parse(input).unwrap();
    assert_eq!(r.entry, "rover_can_driver_devices_status");
    assert_eq!(
        r.path,
        vec![field("data"), PathSeg::Each, field("restart_counter")]
    );
    assert_eq!(r.to_string(), input);

    let r = FieldRef::parse("@time").unwrap();
    assert!(r.is_time());
    assert_eq!(r.to_string(), "@time");
    assert_eq!(FieldRef::TIME, "@time");
    assert!(!FieldRef::parse("robot_pose.x").unwrap().is_time());
}

#[test]
fn parse_errors() {
    for input in ["", "robot_pose", ".x", "a.b[", "a.b[x]", "a..b"] {
        assert!(
            matches!(FieldRef::parse(input), Err(ModelError::BadFieldRef { .. })),
            "{input:?} must be rejected"
        );
    }
}

#[test]
fn bad_field_ref_keeps_input() {
    match FieldRef::parse("a..b") {
        Err(ModelError::BadFieldRef { input, reason }) => {
            assert_eq!(input, "a..b");
            assert!(!reason.is_empty());
        }
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn field_ref_serializes_as_string() {
    let r = FieldRef::parse("robot_pose.pose.position.x").unwrap();
    assert_eq!(
        serde_json::to_string(&r).unwrap(),
        "\"robot_pose.pose.position.x\""
    );
    let back: FieldRef = serde_json::from_str("\"robot_pose.pose.position.x\"").unwrap();
    assert_eq!(back, r);
    assert!(serde_json::from_str::<FieldRef>("\"robot_pose\"").is_err());
}
