//! Registry on hand written packages in a temp dir, plus the vendored set where named.

use std::path::{Path, PathBuf};

use rde_schema::{Registry, Resolution, ResolvedBy, SchemaError};

fn write_msg(root: &Path, full: &str, text: &str) {
    let (pkg, name) = full.split_once('/').unwrap();
    let dir = root.join(pkg).join("msg");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{name}.msg")), text).unwrap();
}

/// Registry of the given `(full name, text)` pairs.
fn registry(msgs: &[(&str, &str)]) -> (tempfile::TempDir, Registry) {
    let tmp = tempfile::tempdir().unwrap();
    for (name, text) in msgs {
        write_msg(tmp.path(), name, text);
    }
    let reg = Registry::load(tmp.path()).unwrap();
    (tmp, reg)
}

fn vendored_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../schemas/msgs")
}

fn vendored() -> Registry {
    Registry::load(&vendored_dir()).unwrap()
}

fn paths(p: &[&str]) -> Vec<String> {
    p.iter().map(|s| s.to_string()).collect()
}

fn res(full: Option<&str>, how: ResolvedBy) -> Resolution {
    Resolution {
        full_type: full.map(str::to_string),
        how,
    }
}

const TIME: (&str, &str) = ("builtin_interfaces/Time", "int32 sec\nuint32 nanosec\n");
const HEADER: (&str, &str) = (
    "std_msgs/Header",
    "builtin_interfaces/Time stamp\nstring frame_id\n",
);

#[test]
fn get_normalizes_msg_infix() {
    let reg = vendored();
    let a = reg.get("sensor_msgs/msg/PointCloud2").expect("with infix");
    let b = reg.get("sensor_msgs/PointCloud2").expect("without infix");
    assert_eq!(a, b);
    assert_eq!(a.full_name, "sensor_msgs/PointCloud2");
    assert!(reg.get("sensor_msgs/Nope").is_none());
    assert!(reg.get("PointCloud2").is_none());
}

#[test]
fn header_and_same_package_types_resolve() {
    let (_tmp, reg) = registry(&[
        TIME,
        HEADER,
        ("pkg/Item", "uint8 can_id\n"),
        ("pkg/Row", "Header header\nItem item\nItem[] items\n"),
    ]);
    let row = reg.get("pkg/Row").unwrap();
    assert_eq!(
        row.fields[0].kind,
        rde_schema::FieldKind::Msg("std_msgs/Header".to_string())
    );
    assert_eq!(
        row.fields[1].kind,
        rde_schema::FieldKind::Msg("pkg/Item".to_string())
    );
    assert_eq!(reg.len(), 4);
    assert_eq!(
        reg.leaf_paths("pkg/Row").unwrap(),
        paths(&[
            "header.frame_id",
            "header.stamp.nanosec",
            "header.stamp.sec",
            "item.can_id",
            "items[].can_id"
        ])
    );
    assert_eq!(reg.leaf_paths("pkg/Nope"), None);
}

#[test]
fn load_reports_unknown_field_type() {
    let tmp = tempfile::tempdir().unwrap();
    write_msg(tmp.path(), "pkg/Row", "Missing m\n");
    let err = Registry::load(tmp.path()).unwrap_err();
    match err {
        SchemaError::UnknownType { in_type, field, ty } => {
            assert_eq!(in_type, "pkg/Row");
            assert_eq!(field, "m");
            assert_eq!(ty, "pkg/Missing");
        }
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn resolve_header_name_unique() {
    let reg = vendored();
    let observed = reg.leaf_paths("geometry_msgs/PoseStamped").unwrap();
    assert_eq!(
        reg.resolve(None, Some("PoseStamped"), &observed),
        res(Some("geometry_msgs/PoseStamped"), ResolvedBy::HeaderName)
    );
}

#[test]
fn resolve_header_name_ambiguous_uses_hint_then_package_order() {
    let (_tmp, reg) = registry(&[
        ("zeta_msgs/Thing", "uint8 a\n"),
        ("geometry_msgs/Thing", "uint8 a\nuint8 b\n"),
        ("sensor_msgs/Thing", "uint8 a\n"),
        ("alpha_msgs/Other", "uint8 a\n"),
    ]);
    let observed = paths(&["a"]);
    // All three fit; geometry_msgs comes before sensor_msgs in the package order and unknown
    // packages come last.
    assert_eq!(
        reg.resolve(None, Some("Thing"), &observed),
        res(Some("geometry_msgs/Thing"), ResolvedBy::HeaderName)
    );
    // A hint among the candidates wins.
    assert_eq!(
        reg.resolve_hinted(None, Some("Thing"), &observed, Some("sensor_msgs/Thing")),
        res(Some("sensor_msgs/Thing"), ResolvedBy::HeaderName)
    );
    // A hint with the infix is normalized; a hint outside the candidates is ignored.
    assert_eq!(
        reg.resolve_hinted(None, Some("Thing"), &observed, Some("zeta_msgs/msg/Thing")),
        res(Some("zeta_msgs/Thing"), ResolvedBy::HeaderName)
    );
    assert_eq!(
        reg.resolve_hinted(None, Some("Thing"), &observed, Some("alpha_msgs/Other")),
        res(Some("geometry_msgs/Thing"), ResolvedBy::HeaderName)
    );
    // Candidates are the types that fit: with "b" observed only geometry_msgs/Thing remains.
    assert_eq!(
        reg.resolve_hinted(
            None,
            Some("Thing"),
            &paths(&["a", "b"]),
            Some("sensor_msgs/Thing")
        ),
        res(Some("geometry_msgs/Thing"), ResolvedBy::HeaderName)
    );
}

#[test]
fn resolve_field_set_v1_pose_stamped() {
    let reg = vendored();
    let observed = paths(&[
        "header.frame_id",
        "header.stamp.nanosec",
        "header.stamp.sec",
        "pose.orientation.w",
        "pose.orientation.x",
        "pose.orientation.y",
        "pose.orientation.z",
        "pose.position.x",
        "pose.position.y",
        "pose.position.z",
    ]);
    assert_eq!(observed.len(), 10);
    assert_eq!(
        reg.resolve(None, None, &observed),
        res(Some("geometry_msgs/PoseStamped"), ResolvedBy::FieldSet)
    );
    // The same set with an unknown header short name falls through to the field set.
    assert_eq!(
        reg.resolve(None, Some("NotAType"), &observed),
        res(Some("geometry_msgs/PoseStamped"), ResolvedBy::FieldSet)
    );
}

#[test]
fn resolve_field_set_empty_message_array() {
    let (_tmp, reg) = registry(&[
        ("pkg/Item", "uint8 can_id\n"),
        ("pkg/Row", "pkg/Item[] data\n"),
    ]);
    // A record whose list was empty observes the plain field name.
    assert_eq!(
        reg.resolve(None, Some("Row"), &paths(&["data"])),
        res(Some("pkg/Row"), ResolvedBy::HeaderName)
    );
    assert_eq!(
        reg.resolve(None, Some("Row"), &paths(&["data[].can_id"])),
        res(Some("pkg/Row"), ResolvedBy::HeaderName)
    );
    // Both seen across records.
    assert_eq!(
        reg.resolve(None, Some("Row"), &paths(&["data", "data[].can_id"])),
        res(Some("pkg/Row"), ResolvedBy::HeaderName)
    );
    // An unknown path does not fit.
    assert_eq!(
        reg.resolve(None, Some("Row"), &paths(&["other"])),
        res(None, ResolvedBy::Unresolved)
    );
    // A plain name that is no array field does not fit either.
    assert_eq!(
        reg.resolve(None, Some("Item"), &paths(&["data"])),
        res(None, ResolvedBy::Unresolved)
    );
}

/// The recorder writes `structure_needs_at_least_one_member: 0` for a message without fields
/// (the member rosidl adds to such a struct): it is that type's one leaf (m12).
#[test]
fn resolve_field_set_empty_message_placeholder() {
    let reg = vendored();
    assert_eq!(
        reg.leaf_paths("std_msgs/Empty").unwrap(),
        ["structure_needs_at_least_one_member"]
    );
    assert_eq!(
        reg.resolve(None, None, &paths(&["structure_needs_at_least_one_member"])),
        res(Some("std_msgs/Empty"), ResolvedBy::FieldSet)
    );
    assert_eq!(
        reg.resolve(
            None,
            Some("Empty"),
            &paths(&["structure_needs_at_least_one_member"])
        ),
        res(Some("std_msgs/Empty"), ResolvedBy::HeaderName)
    );

    // Nested: a field of a type without fields.
    let (_tmp, reg) = registry(&[
        ("pkg/Nothing", ""),
        ("pkg/Holder", "uint8 a\npkg/Nothing n\n"),
    ]);
    assert_eq!(
        reg.leaf_paths("pkg/Holder").unwrap(),
        ["a", "n.structure_needs_at_least_one_member"]
    );
    assert_eq!(
        reg.resolve(
            None,
            None,
            &paths(&["a", "n.structure_needs_at_least_one_member"])
        ),
        res(Some("pkg/Holder"), ResolvedBy::FieldSet)
    );
}

#[test]
fn resolve_plain_primitive_array_fits_any_array_field() {
    let (_tmp, reg) = registry(&[
        TIME,
        HEADER,
        (
            "pkg/Cloud",
            "Header header\nfloat64[] values\nfloat64[3] fixed\n",
        ),
    ]);
    // `values` is a primitive list: its leaf is the plain name already.
    let observed = paths(&["header.frame_id", "values", "fixed"]);
    assert_eq!(
        reg.resolve(None, Some("Cloud"), &observed),
        res(Some("pkg/Cloud"), ResolvedBy::HeaderName)
    );
    // exact() needs equality of sets; here every leaf is observed
    let all = reg.leaf_paths("pkg/Cloud").unwrap();
    assert_eq!(
        reg.resolve(None, None, &all),
        res(Some("pkg/Cloud"), ResolvedBy::FieldSet)
    );
}

#[test]
fn resolve_field_set_ambiguous_is_unresolved() {
    let (_tmp, reg) = registry(&[
        ("std_msgs/UInt16", "uint16 data\n"),
        ("std_msgs/Int16", "int16 data\n"),
        ("std_msgs/Empty", ""),
    ]);
    let observed = paths(&["data"]);
    assert_eq!(
        reg.resolve(None, None, &observed),
        res(None, ResolvedBy::Unresolved)
    );
    assert_eq!(
        reg.resolve_hinted(None, None, &observed, Some("std_msgs/UInt16")),
        res(Some("std_msgs/UInt16"), ResolvedBy::FieldSet)
    );
    // A hint outside the matching set does not help.
    assert_eq!(
        reg.resolve_hinted(None, None, &observed, Some("std_msgs/Empty")),
        res(None, ResolvedBy::Unresolved)
    );
    // No leaves at all: nothing fits, not even the empty message, whose records carry the
    // recorder's placeholder (m12).
    assert_eq!(
        reg.resolve(None, None, &[]),
        res(None, ResolvedBy::Unresolved)
    );
    assert_eq!(
        reg.resolve(None, None, &paths(&["structure_needs_at_least_one_member"])),
        res(Some("std_msgs/Empty"), ResolvedBy::FieldSet)
    );
}

#[test]
fn resolve_manifest_wins() {
    let reg = vendored();
    assert_eq!(
        reg.resolve(
            Some("sensor_msgs/msg/Imu"),
            Some("PoseStamped"),
            &paths(&["x"])
        ),
        res(Some("sensor_msgs/Imu"), ResolvedBy::Manifest)
    );
    // A type the registry does not know is still reported, as the manifest says.
    assert_eq!(
        reg.resolve(Some("made_up/Thing"), None, &[]),
        res(Some("made_up/Thing"), ResolvedBy::Manifest)
    );
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn enum_labels_prefix_rule() {
    let reg = vendored();
    let l = |v: &[(i64, &str)]| {
        Some(
            v.iter()
                .map(|(n, s)| (*n, s.to_string()))
                .collect::<Vec<_>>(),
        )
    };
    assert_eq!(
        reg.enum_labels("r3v_interfaces/VoxelMapUpdate", "kind"),
        l(&[(0, "DELTA"), (1, "FULL")])
    );
    assert_eq!(
        reg.enum_labels("r3v_interfaces/VoxelMapUpdate", "compression"),
        l(&[(0, "NONE"), (1, "ZSTD")])
    );
    assert_eq!(
        reg.enum_labels("scorpio_interfaces/AutonomyManagerState", "state"),
        l(&[
            (0, "IDLE"),
            (1, "EXECUTE"),
            (2, "HALT"),
            (3, "RESUME"),
            (4, "FINISH"),
            (5, "CANCEL")
        ])
    );
    assert_eq!(
        reg.enum_labels(
            "scorpio_interfaces/AutonomyManagerInstructionList",
            "instructions[].instruction"
        ),
        l(&[(0, "GO_TO_XY"), (1, "GO_TO_XYR"), (2, "WAIT"), (3, "HALT")])
    );
    assert_eq!(
        reg.enum_labels("geometry_msgs/PoseStamped", "pose.position.x"),
        None
    );
    // Arrays never get labels, unknown types and paths give None.
    assert_eq!(
        reg.enum_labels("r3v_interfaces/VoxelMapUpdate", "data"),
        None
    );
    assert_eq!(
        reg.enum_labels("r3v_interfaces/VoxelMapUpdate", "nope"),
        None
    );
    assert_eq!(reg.enum_labels("nope/Nope", "kind"), None);
}

#[test]
fn enum_labels_ambiguous_and_sole_field_rules() {
    let (_tmp, reg) = registry(&[(
        "pkg/Many",
        "uint8 A=0\nuint8 B=1\nuint8 one\nuint8 two\nuint8[] arr\nint8 NEG=-1\nint8 only\nbool T=true\n",
    )]);
    // Two plain uint8 fields share the unprefixed constants: nobody gets them.
    assert_eq!(reg.enum_labels("pkg/Many", "one"), None);
    assert_eq!(reg.enum_labels("pkg/Many", "two"), None);
    // The array field never counts and never gets labels.
    assert_eq!(reg.enum_labels("pkg/Many", "arr"), None);
    // Sole int8 field gets negative values.
    assert_eq!(
        reg.enum_labels("pkg/Many", "only"),
        Some(vec![(-1, "NEG".to_string())])
    );
}
