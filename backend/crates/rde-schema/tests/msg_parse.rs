//! Parsing of `.msg` text (no registry involved).

use rde_schema::{ArrayKind, FieldKind, MsgConstant, PrimType, SchemaError, parse_msg};

/// The text of r3v_interfaces/VoxelMapUpdate at r3v-ros e9046c7.
const VOXEL_MAP_UPDATE: &str = "\
# One message of a voxel stream: a change of the voxel map built by
# r3v_voxelizer_node (or of its downsampled copy), or the whole map. See
# docs/voxel-stream.md of the repository for the protocol.

# Blocks that changed since the previous message of the session.
uint8 DELTA=0
# The whole map: replaces everything a renderer holds.
uint8 FULL=1

uint8 COMPRESSION_NONE=0
uint8 COMPRESSION_ZSTD=1

# stamp: when the message was published, frame_id: the voxelizer's fixed frame.
std_msgs/Header header
# Random for every voxelizer start, below 2^53 so that JavaScript numbers
# (e.g. through rosbridge) hold it exactly and can send it back.
uint64 session
# Starts at 0 and grows by 1 with every published message of the session.
uint64 sequence
uint8 kind
# How data is compressed.
uint8 compression
# Edge length of the voxels in data, in meters.
float64 resolution
# Little endian, voxel coordinates in the renderer world (Y-up).
uint8[] data
";

fn field<'a>(t: &'a rde_schema::MsgType, name: &str) -> &'a rde_schema::MsgField {
    t.fields.iter().find(|f| f.name == name).expect(name)
}

#[test]
fn parse_voxel_map_update() {
    let t = parse_msg(
        "r3v_interfaces/VoxelMapUpdate",
        VOXEL_MAP_UPDATE,
        "VoxelMapUpdate.msg",
    )
    .unwrap();
    assert_eq!(t.full_name, "r3v_interfaces/VoxelMapUpdate");
    let names: Vec<&str> = t.fields.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "header",
            "session",
            "sequence",
            "kind",
            "compression",
            "resolution",
            "data"
        ]
    );
    assert_eq!(
        field(&t, "header").kind,
        FieldKind::Msg("std_msgs/Header".to_string())
    );
    assert_eq!(field(&t, "header").array, ArrayKind::None);
    assert_eq!(field(&t, "session").kind, FieldKind::Prim(PrimType::U64));
    assert_eq!(field(&t, "sequence").kind, FieldKind::Prim(PrimType::U64));
    assert_eq!(field(&t, "kind").kind, FieldKind::Prim(PrimType::U8));
    assert_eq!(field(&t, "compression").kind, FieldKind::Prim(PrimType::U8));
    assert_eq!(field(&t, "resolution").kind, FieldKind::Prim(PrimType::F64));
    assert_eq!(field(&t, "data").kind, FieldKind::Prim(PrimType::U8));
    assert_eq!(field(&t, "data").array, ArrayKind::Unbounded);
    let constant = |name: &str, value: &str| MsgConstant {
        name: name.to_string(),
        prim: PrimType::U8,
        value: value.to_string(),
    };
    assert_eq!(
        t.constants,
        vec![
            constant("DELTA", "0"),
            constant("FULL", "1"),
            constant("COMPRESSION_NONE", "0"),
            constant("COMPRESSION_ZSTD", "1"),
        ]
    );
}

#[test]
fn parse_bounded_fixed_defaults_comments() {
    let text = "\
string<=10 name
float64[9] covariance
int32[<=5] v
int32 x 5  # default
# comment
";
    let t = parse_msg("pkg/Thing", text, "Thing.msg").unwrap();
    assert_eq!(t.fields.len(), 4);
    assert_eq!(field(&t, "name").kind, FieldKind::Prim(PrimType::String));
    assert_eq!(field(&t, "name").array, ArrayKind::None);
    assert_eq!(field(&t, "covariance").kind, FieldKind::Prim(PrimType::F64));
    assert_eq!(field(&t, "covariance").array, ArrayKind::Fixed(9));
    assert_eq!(field(&t, "v").kind, FieldKind::Prim(PrimType::I32));
    assert_eq!(field(&t, "v").array, ArrayKind::Bounded(5));
    assert_eq!(field(&t, "x").kind, FieldKind::Prim(PrimType::I32));
    assert_eq!(field(&t, "x").array, ArrayKind::None);
    assert!(t.constants.is_empty());
}

#[test]
fn parse_type_names_and_quoted_hash() {
    let text = "\
Header header
Other o
other_pkg/msg/Far far
other_pkg/Near[] near
string GREETING = \"hello # not a comment\"
bool FLAG=true
";
    let t = parse_msg("pkg/Thing", text, "Thing.msg").unwrap();
    assert_eq!(
        field(&t, "header").kind,
        FieldKind::Msg("std_msgs/Header".to_string())
    );
    assert_eq!(field(&t, "o").kind, FieldKind::Msg("pkg/Other".to_string()));
    assert_eq!(
        field(&t, "far").kind,
        FieldKind::Msg("other_pkg/Far".to_string())
    );
    assert_eq!(
        field(&t, "near").kind,
        FieldKind::Msg("other_pkg/Near".to_string())
    );
    assert_eq!(field(&t, "near").array, ArrayKind::Unbounded);
    assert_eq!(t.constants.len(), 2);
    assert_eq!(t.constants[0].prim, PrimType::String);
    assert_eq!(t.constants[0].value, "\"hello # not a comment\"");
    assert_eq!(t.constants[1].prim, PrimType::Bool);
    assert_eq!(t.constants[1].value, "true");
}

#[test]
fn parse_error_has_line() {
    let err = parse_msg("pkg/Bad", "uint8 = 3\n", "Bad.msg").unwrap_err();
    match err {
        SchemaError::Parse { line, file, .. } => {
            assert_eq!(line, 1);
            assert_eq!(file, "Bad.msg");
        }
        other => panic!("unexpected error {other:?}"),
    }
    let err = parse_msg("pkg/Bad", "# c\n\nuint8 ok\nint32[x] bad\n", "Bad.msg").unwrap_err();
    assert!(matches!(err, SchemaError::Parse { line: 4, .. }), "{err:?}");
}
