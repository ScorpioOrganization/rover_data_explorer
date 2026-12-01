//! The text emitter against bytes of real recorder files and the rules of `yaml_saver`.

use rand_chacha::rand_core::Rng;
use rde_fixtures::FormatVersion::{V1, V2, V3, V4};
use rde_fixtures::{
    NameStyle, Val, case_rng, fmt_float, fmt_float_v4, fmt_float32_v4, header, record, session_name,
};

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

#[test]
fn v4_header_has_the_format_version_line() {
    assert_eq!(
        header(V4, 5, Some("PoseStamped")),
        "data:\n  start_timestamp: 5\n  type: \"PoseStamped\"\n  format_version: 4\n  messages:\n"
    );
    assert_eq!(
        header(V3, 5, Some("PoseStamped")),
        "data:\n  start_timestamp: 5\n  type: \"PoseStamped\"\n  messages:\n"
    );
}

#[test]
fn v4_float64_is_the_shortest_round_trip_text() {
    for (value, text) in [
        (0.1 + 0.2, "0.30000000000000004"),
        (0.1, "0.1"),
        (100.0, "100.0"),
        (3.0, "3.0"),
        (1.0, "1.0"),
        (0.0, "0.0"),
        (-0.0, "-0.0"),
        (-2.5, "-2.5"),
        (1e-7, "1e-07"),
        (1e21, "1e+21"),
        (1e20, "1e+20"),
        (1.5e-10, "1.5e-10"),
        (1e5, "1e+05"),
        (1e4, "10000.0"),
        (123_456.789, "123456.789"),
        (0.000_123, "0.000123"),
        (0.000_01, "1e-05"),
        (0.000_001, "1e-06"),
        (1.0 / 3.0, "0.3333333333333333"),
        (5e-324, "5e-324"),
        (f64::MAX, "1.7976931348623157e+308"),
        (f64::NAN, ".nan"),
        (-f64::NAN, ".nan"),
        (f64::INFINITY, ".inf"),
        (f64::NEG_INFINITY, "-.inf"),
    ] {
        assert_eq!(fmt_float_v4(value), text, "{value:?}");
    }
}

#[test]
fn v4_float32_is_the_shortest_round_trip_text_of_the_f32() {
    for (value, text) in [
        (0.1f32, "0.1"),
        (1.0, "1.0"),
        (16_777_216.0, "16777216.0"),
        (3.4e38, "3.4e+38"),
        (1e-7, "1e-07"),
        (-61.5, "-61.5"),
        (f32::NAN, ".nan"),
        (f32::NEG_INFINITY, "-.inf"),
    ] {
        assert_eq!(fmt_float32_v4(value), text, "{value:?}");
    }
    // the same f32 widened to f64 needs 17 digits, in v1 to v3 and when printed as a float64
    assert_eq!(fmt_float_v4(f64::from(0.1f32)), "0.10000000149011612");
    for v in [V1, V2, V3] {
        let text = record(v, 1, &msg(vec![("a", Val::Float32(0.1))]));
        assert!(text.ends_with("      a: 0.100000\n"), "{text}");
    }
    assert!(record(V4, 1, &msg(vec![("a", Val::Float32(0.1))])).ends_with("      a: 0.1\n"));
}

#[test]
fn v4_strings_are_one_escaped_line() {
    let line = |text: &str| record(V4, 1, &msg(vec![("a", s(text))]));
    assert!(
        line("He said \"hi\"\n\tpath\\x\u{e9} \u{1}")
            .ends_with("      a: \"He said \\\"hi\\\"\\n\\tpath\\\\x\u{e9} \\x01\"\n")
    );
    assert!(line("a\r\0b\u{7f}\u{1f}").ends_with("      a: \"a\\r\\0b\\x7F\\x1F\"\n"));
    assert!(line("\u{85}\u{2028}\u{2029}").ends_with("      a: \"\\N\\L\\P\"\n"));
    assert!(line("").ends_with("      a: \"\"\n"));
    assert!(line("a: b # c").ends_with("      a: \"a: b # c\"\n"));
    // v3 keeps the block form for a newline
    assert!(
        record(V3, 1, &msg(vec![("a", s("x\ny"))]))
            .ends_with("      a: |\n          x\n          y\n")
    );
    // an array of strings: block list, items escaped
    let array = Val::Array(vec![s("a\"b"), s("c\nd")]);
    assert!(
        record(V4, 1, &msg(vec![("a", array)]))
            .ends_with("      a:\n        - \"a\\\"b\"\n        - \"c\\nd\"\n")
    );
}

#[test]
fn v4_primitive_arrays_are_flow_lists() {
    let list = Val::PrimArray(vec![Val::Float(0.1), Val::Float(3.0), Val::Float(f64::NAN)]);
    assert!(record(V4, 1, &msg(vec![("a", list)])).ends_with("      a: [0.1, 3.0, .nan]\n"));
}
