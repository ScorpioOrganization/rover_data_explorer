//! `values_v3`: one entry per row of the value encoding table of docs/data-formats.md, in
//! format v3. `values_v1` reuses [`values_case`] for the v1 forms.
//!
//! The entries with a made up type use the package `rde_test_msgs`: no real message has all of
//! these field kinds.

use crate::entries::{
    Clock, EntryPlan, Rnd, build_entry, msg, pose_stamped, session_zero, shuffled, text, uint,
};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::{FormatVersion, Val};

pub fn build(style: NameStyle) -> Case {
    values_case("values_v3", FormatVersion::V3, style)
}

/// Records of one entry at 1, 2, 3, ... seconds after the start.
fn at(clock: &Clock, values: Vec<Val>) -> Vec<(i64, Val)> {
    values
        .into_iter()
        .enumerate()
        .map(|(k, v)| (clock.at_s(1.0 + k as f64), v))
        .collect()
}

/// The value entries in `version` (v3 and v4 flow lists, or the v1 and v2 block lists).
// 3.14 is the value of the encoding table, not an approximation of pi.
#[allow(clippy::approx_constant)]
pub fn values_case(case: &str, version: FormatVersion, style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case(case);
    let clock = Clock::random(&mut rnd);
    let v3 = matches!(version, FormatVersion::V3 | FormatVersion::V4);
    let start = clock.start_ns;
    let plan = |name: &str, full_type: &str| EntryPlan::new(name, version, full_type, start);
    let mut session = Session::dir(&session_zero(style));
    let add = |session: &mut Session, name: &str, plan: EntryPlan| {
        session.add_entry(name, build_entry(&plan));
    };

    // floats: std::to_string, six decimals
    let floats = |values: [f64; 8], f32v: f32| {
        msg([
            ("pi", Val::Float(values[0])),
            ("tiny", Val::Float(values[1])),
            ("negative_tiny", Val::Float(values[2])),
            ("negative_zero", Val::Float(values[3])),
            ("not_a_number", Val::Float(values[4])),
            ("negative_nan", Val::Float(values[5])),
            ("infinity", Val::Float(values[6])),
            ("negative_infinity", Val::Float(values[7])),
            ("single", Val::Float32(f32v)),
            ("big", Val::Float(1e20)),
        ])
    };
    let special = [
        3.14,
        1e-7,
        -1e-7,
        -0.0,
        f64::NAN,
        -f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
    ];
    let ordinary = [-2.5, 0.000_001, -0.000_001, 0.0, 1.0, -1.0, 1e9, -1e9];
    let records = at(
        &clock,
        vec![
            floats(special, 0.1f32),
            floats(ordinary, -16777216.0f32),
            floats(special, 3.4e38f32),
        ],
    );
    add(
        &mut session,
        "float_values",
        plan("float_values", "rde_test_msgs/FloatValues").shuffled_records(&mut rnd, records),
    );

    // integers and bool
    let ints = |a: i64, b: u64| {
        msg([
            ("signed_min", Val::Int(a)),
            ("unsigned_max", Val::UInt(b)),
            ("signed_max", Val::Int(i64::MAX)),
            ("zero", Val::Int(0)),
            ("minus_one", Val::Int(-1)),
        ])
    };
    let records = at(
        &clock,
        vec![
            ints(i64::MIN, u64::MAX),
            ints(-7, 7),
            ints(i64::MIN, u64::MAX),
        ],
    );
    add(
        &mut session,
        "int_values",
        plan("int_values", "rde_test_msgs/IntValues").shuffled_records(&mut rnd, records),
    );
    let flags = |a: bool, b: bool| msg([("on", Val::Bool(a)), ("off", Val::Bool(b))]);
    let records = at(
        &clock,
        vec![flags(true, false), flags(false, true), flags(true, true)],
    );
    add(
        &mut session,
        "bool_values",
        plan("bool_values", "rde_test_msgs/BoolValues").shuffled_records(&mut rnd, records),
    );

    // char and octet scalars: hex with prefix, zero prints as 0
    let chars = |c: u32| {
        msg([
            ("letter", Val::Char(c)),
            ("delete", Val::Char(0x7f)),
            ("zero", Val::Char(0)),
            ("octet", Val::Char(0xff)),
        ])
    };
    let records = at(&clock, vec![chars(0x41), chars(0x5a), chars(0x20)]);
    add(
        &mut session,
        "char_values",
        plan("char_values", "rde_test_msgs/CharValues").shuffled_records(&mut rnd, records),
    );

    // arrays of primitives: flow list in v3, block list before; octets are decimal in v3 flow
    // lists and hex `CharData` elements in block lists
    let octets = |values: &[u64]| {
        Val::PrimArray(
            values
                .iter()
                .map(|&n| {
                    if v3 {
                        Val::UInt(n)
                    } else {
                        Val::Char(n as u32)
                    }
                })
                .collect(),
        )
    };
    let arrays = |bytes: &[u64], chars: &[u32]| {
        msg([
            (
                "chars",
                Val::PrimArray(chars.iter().map(|&c| Val::Char(c)).collect()),
            ),
            ("octets", octets(bytes)),
            (
                "bytes",
                Val::PrimArray(bytes.iter().map(|&b| uint(b)).collect()),
            ),
            (
                "floats",
                Val::PrimArray([0.5, -0.25, 1e-7].map(Val::Float).to_vec()),
            ),
            (
                "ints",
                Val::PrimArray([-3, 0, 40000].map(Val::Int).to_vec()),
            ),
            (
                "flags",
                Val::PrimArray([true, false, true].map(Val::Bool).to_vec()),
            ),
            ("empty_bytes", Val::PrimArray(Vec::new())),
        ])
    };
    let records = at(
        &clock,
        vec![
            arrays(&[0, 0, 128, 63], &[0x41, 0, 0x7f]),
            arrays(&[255, 1], &[0, 0x42]),
            arrays(&[0, 0, 128, 63], &[0x41, 0, 0x7f]),
        ],
    );
    add(
        &mut session,
        "primitive_arrays",
        plan("primitive_arrays", "rde_test_msgs/PrimitiveArrays")
            .shuffled_records(&mut rnd, records),
    );

    // empty arrays of strings and messages are `key:` with nothing after it
    let empties = |names: Vec<Val>| {
        msg([
            ("names", Val::Array(names)),
            ("empty_strings", Val::Array(Vec::new())),
            ("empty_messages", Val::Array(Vec::new())),
        ])
    };
    let records = at(
        &clock,
        vec![
            empties(vec![text("a"), text("b")]),
            empties(Vec::new()),
            empties(vec![text("c")]),
        ],
    );
    add(
        &mut session,
        "empty_arrays",
        plan("empty_arrays", "rde_test_msgs/EmptyArrays").shuffled_records(&mut rnd, records),
    );

    // wstring and unknown types
    let wide = |s: &str| msg([("wide", Val::Unsupported), ("plain", text(s))]);
    let records = at(&clock, vec![wide("one"), wide("two"), wide("three")]);
    add(
        &mut session,
        "unsupported_type",
        plan("unsupported_type", "rde_test_msgs/WideString").shuffled_records(&mut rnd, records),
    );

    // a failed deserialization is a record whose message is a string
    let good = |n: u64| msg([("number", uint(n)), ("label", text("x"))]);
    let failed = Val::Str("Deserialization failed!".to_string());
    let records = at(&clock, vec![good(1), failed, good(3)]);
    add(
        &mut session,
        "deserialization_failed",
        plan("deserialization_failed", "rde_test_msgs/Sometimes")
            .shuffled_records(&mut rnd, records),
    );

    // std_msgs/Empty has one placeholder member
    let empty = || msg([("structure_needs_at_least_one_member", uint(0))]);
    let records = at(&clock, vec![empty(), empty(), empty()]);
    add(
        &mut session,
        "empty_message",
        plan("empty_message", "std_msgs/Empty").records(records),
    );

    // the field order changes from record to record (never happens on the rover, a parser must
    // not rely on it within a file either)
    let mut pose_records = Vec::new();
    for k in 0..4u64 {
        let t = clock.at_s(1.0 + k as f64);
        let value = pose_stamped(&mut rnd, t - 20_000_000, k);
        pose_records.push((t, shuffled(value, 1000 + k)));
    }
    add(
        &mut session,
        "field_order",
        plan("field_order", "geometry_msgs/PoseStamped").records(pose_records),
    );

    let mut out = Case::new(case);
    out.sessions.push(session);
    out
}
