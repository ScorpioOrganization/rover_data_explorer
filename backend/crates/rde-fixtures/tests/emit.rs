//! The text emitter against bytes of real recorder files and the rules of `yaml_saver`.

use rand_chacha::rand_core::Rng;
use rde_fixtures::FormatVersion::{V1, V2, V3};
use rde_fixtures::{NameStyle, Val, case_rng, fmt_float, header, record, session_name};

fn msg(fields: Vec<(&str, Val)>) -> Val {
    Val::Msg(
        fields
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

fn s(text: &str) -> Val {
    Val::Str(text.to_string())
}

/// Head of `robot_pose.yaml` of local session 0 (2026-03-21), format v1.
const REAL_POSE_HEAD: &str = "data:
  start_timestamp: 1774131639824250210
  messages:
  - timestamp: 1774131639924356571
    message:
      pose:
        orientation:
          w: 0.733616
          z: -0.679560
          y: -0.001705
          x: -0.001351
        position:
          z: 0.003416
          y: 0.029802
          x: -0.006288
      header:
        frame_id: \"map\"
        stamp:
          nanosec: 801467370
          sec: 1774131639
";

#[test]
fn emit_v1_pose_matches_real_bytes() {
    let pose = msg(vec![
        (
            "pose",
            msg(vec![
                (
                    "orientation",
                    msg(vec![
                        ("w", Val::Float(0.733616)),
                        ("z", Val::Float(-0.67956)),
                        ("y", Val::Float(-0.001705)),
                        ("x", Val::Float(-0.001351)),
                    ]),
                ),
                (
                    "position",
                    msg(vec![
                        ("z", Val::Float(0.003416)),
                        ("y", Val::Float(0.029802)),
                        ("x", Val::Float(-0.006288)),
                    ]),
                ),
            ]),
        ),
        (
            "header",
            msg(vec![
                ("frame_id", s("map")),
                (
                    "stamp",
                    msg(vec![
                        ("nanosec", Val::UInt(801467370)),
                        ("sec", Val::Int(1774131639)),
                    ]),
                ),
            ]),
        ),
    ]);
    let text = header(V1, 1774131639824250210, None) + &record(V1, 1774131639924356571, &pose);
    assert_eq!(text, REAL_POSE_HEAD);
}

#[test]
fn emit_v1_header_only_is_57_bytes() {
    assert_eq!(header(V1, 1774131639924356571, None).len(), 57);
    assert_eq!(
        header(V1, 7, Some("Ignored")),
        "data:\n  start_timestamp: 7\n  messages:\n"
    );
}

#[test]
fn emit_v3_header_has_quoted_type() {
    // current_instruction_list.yaml of local session 3 (2026-08-08), a 98 byte header only file.
    let real = "data:\n  start_timestamp: 1786186681595298174\n  type: \"AutonomyManagerInstructionList\"\n  messages:\n";
    let h = header(
        V3,
        1786186681595298174,
        Some("AutonomyManagerInstructionList"),
    );
    assert_eq!(h, real);
    assert_eq!(h.len(), 98);
    assert!(h.contains("  type: \"AutonomyManagerInstructionList\"\n"));
    // With a one digit start time the same header is 18 bytes shorter.
    assert_eq!(
        header(V3, 1, Some("AutonomyManagerInstructionList")).len(),
        80
    );
    assert_eq!(header(V2, 5, Some("Int32")), header(V3, 5, Some("Int32")));
    // std::quoted escapes the delimiter and the escape character.
    assert!(header(V3, 1, Some("a\"b\\c")).contains("  type: \"a\\\"b\\\\c\"\n"));
}

#[test]
// 3.14 is a value to format, not an approximation of pi.
#[allow(clippy::approx_constant)]
fn float_formatting_matches_std_to_string() {
    assert_eq!(fmt_float(3.14), "3.140000");
    assert_eq!(fmt_float(1e-7), "0.000000");
    assert_eq!(fmt_float(-1e-7), "-0.000000");
    assert_eq!(fmt_float(-0.0), "-0.000000");
    assert_eq!(fmt_float(f64::NAN), "nan");
    assert_eq!(fmt_float(-f64::NAN), "-nan");
    assert_eq!(fmt_float(f64::INFINITY), "inf");
    assert_eq!(fmt_float(f64::NEG_INFINITY), "-inf");
    assert_eq!(fmt_float(1e20), "100000000000000000000.000000");
    assert_eq!(fmt_float(f64::from(0.1f32)), "0.100000");
    // Exact ties round to even, as glibc printf does: 1/128 = 0.0078125.
    assert_eq!(fmt_float(0.0078125), "0.007812");
    assert_eq!(fmt_float(0.0234375), "0.023438");
    assert_eq!(fmt_float(-0.0078125), "-0.007812");
}

#[test]
fn char_scalar_zero_is_0_and_list_zero_is_0x0() {
    let m = msg(vec![("c", Val::Char(0)), ("d", Val::Char(0x41))]);
    let r = record(V3, 1, &m);
    assert!(r.contains("      c: 0\n"), "{r}");
    assert!(r.contains("      d: 0x41\n"), "{r}");

    let arr = msg(vec![(
        "a",
        Val::PrimArray(vec![Val::Char(0x41), Val::Char(0)]),
    )]);
    let r3 = record(V3, 1, &arr);
    assert!(r3.ends_with("      a: [0x41, 0x0]\n"), "{r3}");
    let r1 = record(V1, 1, &arr);
    assert!(
        r1.ends_with("      a:\n        - 0x41\n        - 0\n"),
        "{r1}"
    );
}

#[test]
fn primitive_arrays_by_version() {
    let full = msg(vec![
        ("data", Val::PrimArray(vec![Val::Int(0), Val::Int(128)])),
        ("x", Val::Int(1)),
    ]);
    let empty = msg(vec![("data", Val::PrimArray(vec![])), ("x", Val::Int(1))]);
    assert!(record(V3, 1, &full).ends_with("      data: [0, 128]\n      x: 1\n"));
    assert!(record(V3, 1, &empty).ends_with("      data: []\n      x: 1\n"));
    for v in [V1, V2] {
        assert!(
            record(v, 1, &full).ends_with("      data:\n        - 0\n        - 128\n      x: 1\n")
        );
        assert!(record(v, 1, &empty).ends_with("      data:\n      x: 1\n"));
    }
    let mixed = msg(vec![(
        "v",
        Val::PrimArray(vec![
            Val::Bool(true),
            Val::UInt(u64::MAX),
            Val::Int(-3),
            Val::Float(1.0),
            Val::Float(f64::NAN),
        ]),
    )]);
    assert!(
        record(V3, 1, &mixed)
            .ends_with("      v: [true, 18446744073709551615, -3, 1.000000, nan]\n")
    );
}

#[test]
fn message_array_elements_are_bare_dashes() {
    let m = msg(vec![(
        "devices",
        Val::Array(vec![
            msg(vec![("can_id", Val::UInt(1))]),
            msg(vec![("can_id", Val::UInt(2)), ("ok", Val::Bool(false))]),
        ]),
    )]);
    let r = record(V3, 1, &m);
    assert_eq!(
        r,
        "  - timestamp: 1\n    message:\n      devices:\n        -\n          can_id: 1\n        -\n          can_id: 2\n          ok: false\n"
    );
    let names = msg(vec![("names", Val::Array(vec![s("a"), Val::Unsupported]))]);
    assert!(
        record(V1, 1, &names)
            .ends_with("      names:\n        - \"a\"\n        - \"<unsupported type>\"\n")
    );
}

#[test]
fn empty_string_or_message_array_is_bare_key() {
    let m = msg(vec![("name", Val::Array(vec![])), ("next", Val::Int(1))]);
    for v in [V1, V2, V3] {
        assert!(record(v, 1, &m).ends_with("    message:\n      name:\n      next: 1\n"));
    }
}

#[test]
fn block_string_lines_four_deeper_than_key() {
    let m = msg(vec![("k", s("a\n\nb\n")), ("n", s("\n"))]);
    assert_eq!(
        record(V3, 2, &m),
        "  - timestamp: 2\n    message:\n      k: |\n          a\n          \n          b\n      n: |\n          \n"
    );
}

#[test]
fn strings_are_not_escaped() {
    let m = msg(vec![("s", s("say \"hi\" \\ ok")), ("e", s(""))]);
    assert!(record(V3, 1, &m).ends_with("      s: \"say \"hi\" \\ ok\"\n      e: \"\"\n"));
}

#[test]
fn unsupported_and_failed() {
    let m = msg(vec![("w", Val::Unsupported)]);
    assert!(record(V3, 1, &m).ends_with("      w: \"<unsupported type>\"\n"));
    assert_eq!(
        record(V1, 9, &s("Deserialization failed!")),
        "  - timestamp: 9\n    message: \"Deserialization failed!\"\n"
    );
}

#[test]
fn scalars() {
    let m = msg(vec![
        ("t", Val::Bool(true)),
        ("f", Val::Bool(false)),
        ("i", Val::Int(i64::MIN)),
        ("u", Val::UInt(u64::MAX)),
    ]);
    assert!(record(V3, 1, &m).ends_with(
        "      t: true\n      f: false\n      i: -9223372036854775808\n      u: 18446744073709551615\n"
    ));
}

#[test]
fn session_name_styles() {
    let t = chrono::NaiveDate::from_ymd_opt(2026, 8, 8)
        .unwrap()
        .and_hms_opt(12, 58, 1)
        .unwrap();
    assert_eq!(
        session_name(3, t, NameStyle::Colon),
        "00000000000000000003_2026-08-08_12:58:01"
    );
    assert_eq!(
        session_name(3, t, NameStyle::Underscore),
        "00000000000000000003_2026-08-08_12_58_01"
    );
}

#[test]
fn case_rng_is_seeded_from_the_case_name() {
    let a: Vec<u64> = (0..4).map(|_| case_rng("v1_basic").next_u64()).collect();
    assert!(a.windows(2).all(|w| w[0] == w[1]));
    let mut x = case_rng("v1_basic");
    let mut y = case_rng("v1_basic");
    let mut z = case_rng("v2_basic");
    let xs: Vec<u64> = (0..8).map(|_| x.next_u64()).collect();
    let ys: Vec<u64> = (0..8).map(|_| y.next_u64()).collect();
    let zs: Vec<u64> = (0..8).map(|_| z.next_u64()).collect();
    assert_eq!(xs, ys);
    assert_ne!(xs, zs);
}
