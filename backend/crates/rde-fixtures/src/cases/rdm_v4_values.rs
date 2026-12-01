//! `rdm_v4_values`: numbers in format v4. Shortest round trip floats (float64 and float32 print
//! differently), integral floats that keep their `.0`, exponent forms, the YAML spellings of nan
//! and infinity, integers that must stay integers, and flow lists of all of these.

use crate::entries::{Clock, EntryPlan, Rnd, build_entry, msg, session_zero, uint};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::{FormatVersion, Val};

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("rdm_v4_values");
    let clock = Clock::random(&mut rnd);
    let start = clock.start_ns;
    let at = |values: Vec<Val>| -> Vec<(i64, Val)> {
        values
            .into_iter()
            .enumerate()
            .map(|(k, v)| (clock.at_s(1.0 + k as f64), v))
            .collect()
    };
    let plan =
        |name: &str, full_type: &str| EntryPlan::new(name, FormatVersion::V4, full_type, start);
    let mut session = Session::dir(&session_zero(style));
    let mut add = |name: &str, plan: EntryPlan| session.add_entry(name, build_entry(&plan));

    // float64: `0.1 + 0.2` needs 17 digits; `100.0` and `3.0` keep their `.0`; `1e-07` and
    // `1e+21` use an exponent because it is shorter; `1e+05` is the shorter form of 100000.
    let doubles = |sum: f64, whole: f64, small: f64, big: f64, mid: f64| {
        msg([
            ("sum", Val::Float(sum)),
            ("whole", Val::Float(whole)),
            ("small", Val::Float(small)),
            ("big", Val::Float(big)),
            ("mid", Val::Float(mid)),
            ("third", Val::Float(1.0 / 3.0)),
            ("negative_zero", Val::Float(-0.0)),
            ("zero", Val::Float(0.0)),
            ("smallest", Val::Float(5e-324)),
            ("largest", Val::Float(f64::MAX)),
            ("fixed_wins_tie", Val::Float(1e4)),
            ("exponent_wins", Val::Float(1e5)),
        ])
    };
    let records = at(vec![
        doubles(0.1 + 0.2, 100.0, 1e-7, 1e21, -2.5),
        doubles(0.1, 3.0, -1e-7, 1e22, 123_456.789),
        doubles(0.1 + 0.2, 1.0, 1.5e-10, -1e21, 0.000_123),
    ]);
    add(
        "doubles",
        plan("doubles", "rde_test_msgs/Doubles").shuffled_records(&mut rnd, records),
    );

    // float32: the text is the shortest one of the f32, not of the widened f64
    let singles = |a: f32, b: f32| {
        msg([
            ("tenth", Val::Float32(a)),
            ("whole", Val::Float32(b)),
            ("two_pow_24", Val::Float32(16_777_216.0)),
            ("tiny", Val::Float32(1e-7)),
            ("huge", Val::Float32(3.4e38)),
            ("smallest_normal", Val::Float32(f32::MIN_POSITIVE)),
            ("third", Val::Float32(1.0 / 3.0)),
            ("negative", Val::Float32(-61.5)),
        ])
    };
    let records = at(vec![
        singles(0.1, 1.0),
        singles(0.3, 100.0),
        singles(-0.1, 12_345.0),
    ]);
    add(
        "singles",
        plan("singles", "rde_test_msgs/Singles").shuffled_records(&mut rnd, records),
    );

    // nan and infinity: `.nan` for either sign, `.inf`, `-.inf`
    let specials = |a: f64, b: f32| {
        msg([
            ("not_a_number", Val::Float(a)),
            ("negative_nan", Val::Float(-f64::NAN)),
            ("infinity", Val::Float(f64::INFINITY)),
            ("negative_infinity", Val::Float(f64::NEG_INFINITY)),
            ("single_nan", Val::Float32(b)),
            ("single_infinity", Val::Float32(f32::INFINITY)),
            ("single_negative_infinity", Val::Float32(f32::NEG_INFINITY)),
        ])
    };
    let records = at(vec![
        specials(f64::NAN, f32::NAN),
        specials(f64::NAN, -f32::NAN),
        specials(-f64::NAN, f32::NAN),
    ]);
    add(
        "special_floats",
        plan("special_floats", "rde_test_msgs/SpecialFloats").shuffled_records(&mut rnd, records),
    );

    // integers stay integers, also the ones that look like floats of another field
    let ints = |a: i64, b: u64| {
        msg([
            ("signed_min", Val::Int(a)),
            ("unsigned_max", Val::UInt(b)),
            ("three", Val::Int(3)),
            ("zero", Val::Int(0)),
            ("minus_one", Val::Int(-1)),
            ("count", uint(100)),
        ])
    };
    let records = at(vec![
        ints(i64::MIN, u64::MAX),
        ints(-7, 7),
        ints(i64::MIN, u64::MAX),
    ]);
    add(
        "integers",
        plan("integers", "rde_test_msgs/Integers").shuffled_records(&mut rnd, records),
    );

    // flow lists: floats (integral ones keep `.0`, so they stay floats), float32, special values,
    // and the integer, byte and boolean lists around them
    let lists = |extra: f64| {
        msg([
            (
                "doubles",
                Val::PrimArray(vec![Val::Float(0.1), Val::Float(3.0), Val::Float(f64::NAN)]),
            ),
            (
                "mixed_specials",
                Val::PrimArray(
                    [extra, f64::INFINITY, f64::NEG_INFINITY, -0.0, 1e-7, 1e21]
                        .map(Val::Float)
                        .to_vec(),
                ),
            ),
            (
                "singles",
                Val::PrimArray([0.1f32, 1.0, 16_777_216.0, 1e-7].map(Val::Float32).to_vec()),
            ),
            (
                "whole_floats",
                Val::PrimArray([1.0, 2.0, 3.0].map(Val::Float).to_vec()),
            ),
            (
                "ints",
                Val::PrimArray([-3, 0, 40_000].map(Val::Int).to_vec()),
            ),
            ("bytes", Val::PrimArray([0, 1, 255].map(Val::UInt).to_vec())),
            (
                "flags",
                Val::PrimArray([true, false].map(Val::Bool).to_vec()),
            ),
            ("empty", Val::PrimArray(Vec::new())),
        ])
    };
    let records = at(vec![lists(0.5), lists(-0.25), lists(2.0)]);
    add(
        "float_lists",
        plan("float_lists", "rde_test_msgs/FloatLists").shuffled_records(&mut rnd, records),
    );

    let mut out = Case::new("rdm_v4_values");
    out.sessions.push(session);
    out
}
