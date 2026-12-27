//! Summary results (M3.5): statistics per field and the time in each state.

mod common;

use arrow::record_batch::RecordBatch;
use common::{req, req_with, scatter};
use rde_model::{
    Aggregate, CondMode, Condition, Encoding, Encodings, Interval, ViewKind, ViewSpec,
};
use rde_query::test_support::{
    ChildSpec, Col, at, build_session, col_f64, col_str, enc, meta, on_change, open_fixture,
    periodic, win,
};
use rde_query::{QueryError, SessionQuery};
use serde_json::json;

const CURRENT: &str = "vesc1_current.data";
const STATE: &str = "autonomy_manager_state.state";
const LINK: &str = "routerboard_base_link_2_4ghz.link_up";

fn summary(ys: &[(&str, Option<Aggregate>)]) -> ViewSpec {
    let y = ys.iter().map(|(field, aggregate)| Encoding {
        aggregate: *aggregate,
        ..enc(field)
    });
    ViewSpec {
        kind: ViewKind::Summary,
        encodings: Encodings {
            y: y.collect(),
            ..Encodings::default()
        },
        ..scatter("a.x", "a.y")
    }
}

fn strs(values: &[&str]) -> Vec<Option<String>> {
    values.iter().map(|v| Some((*v).to_string())).collect()
}

fn stat_of(b: &RecordBatch, field: &str, stat: &str) -> f64 {
    let (fields, stats) = (col_str(b, "field"), col_str(b, "stat"));
    let row = (0..b.num_rows())
        .find(|&i| fields[i].as_deref() == Some(field) && stats[i].as_deref() == Some(stat))
        .unwrap_or_else(|| panic!("no {stat} of {field}"));
    col_f64(b, "value")[row].expect("a value")
}

fn stat(b: &RecordBatch, stat: &str) -> f64 {
    let field = col_str(b, "field")[0].clone().expect("a field");
    stat_of(b, &field, stat)
}

fn cond_only_eq(field: &str, value: serde_json::Value) -> Condition {
    Condition {
        mode: CondMode::Only,
        ..common::cond_exclude_eq(field, value)
    }
}

/// The `time_in_state` rows: labels exactly and in order, seconds within 1e-6.
fn assert_states(b: &RecordBatch, expected: &[(&str, f64)]) {
    let (stats, labels, values) = (col_str(b, "stat"), col_str(b, "label"), col_f64(b, "value"));
    let states: Vec<(String, f64)> = (0..b.num_rows())
        .filter(|&i| stats[i].as_deref() == Some("time_in_state"))
        .map(|i| (labels[i].clone().expect("a label"), values[i].expect("s")))
        .collect();
    let names: Vec<&str> = states.iter().map(|(l, _)| l.as_str()).collect();
    let wanted: Vec<&str> = expected.iter().map(|(l, _)| *l).collect();
    assert_eq!(names, wanted);
    for ((label, s), (_, wanted)) in states.iter().zip(expected) {
        assert!((s - wanted).abs() < 1e-6, "{label}: {s} s, not {wanted} s");
    }
}

fn sec(t0: f64, t1: f64) -> Interval {
    Interval {
        t0_ns: at(t0),
        t1_ns: at(t1),
    }
}

#[test]
fn summary_numeric_default_stats() {
    let q = open_fixture("m3_pose_gap");
    let b = q
        .run(&req(summary(&[(CURRENT, None)]), win(&q, 0.0, 180.0)))
        .unwrap();
    assert_eq!(col_str(&b, "field"), strs(&[CURRENT; 4]));
    assert_eq!(col_str(&b, "stat"), strs(&["min", "max", "mean", "count"]));
    assert_eq!(col_f64(&b, "value"), [10.0, 20.0, 15.0, 360.0].map(Some));
    assert_eq!(col_str(&b, "label"), strs(&[""; 4]));
    for (key, value) in [
        ("rde.kind", "summary"),
        ("rde.downsampled", "false"),
        ("rde.base_entry", ""),
        ("rde.rows_in_window", "360"),
        ("rde.rows_after_conditions", "360"),
        ("rde.unmatched_series", "[]"),
        ("rde.bucket_ns", "0"),
        ("rde.missing_fields", ""),
    ] {
        assert_eq!(meta(&b, key), value, "{key}");
    }
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn summary_time_in_state_on_change() {
    let q = open_fixture("m3_pose_gap");
    let b = q
        .run(&req(summary(&[(STATE, None)]), win(&q, 0.0, 180.0)))
        .unwrap();
    // States 0, 1, 5, 1, 4 at 0, 10, 50, 130, 170 s; the session ends at 179.5 s.
    assert_states(
        &b,
        &[
            ("IDLE", 10.0),
            ("EXECUTE", 80.0),
            ("FINISH", 9.5),
            ("CANCEL", 80.0),
        ],
    );
    assert_eq!(stat(&b, "count"), 5.0);
    assert_eq!(col_str(&b, "stat")[0].as_deref(), Some("count"));
}

#[test]
fn summary_time_in_state_bool_periodic() {
    let q = open_fixture("m3_pose_gap");
    let b = q
        .run(&req(summary(&[(LINK, None)]), win(&q, 0.0, 180.0)))
        .unwrap();
    assert_states(&b, &[("false", 15.0), ("true", 164.5)]);
}

#[test]
fn summary_aggregate_selects_one_stat() {
    let q = open_fixture("m3_pose_gap");
    let w = win(&q, 0.0, 180.0);
    for (a, name, value) in [
        (Aggregate::Max, "max", 20.0),
        (Aggregate::Min, "min", 10.0),
        (Aggregate::Mean, "mean", 15.0),
        (Aggregate::Median, "median", 15.0),
        (Aggregate::Sum, "sum", 5400.0),
        (Aggregate::First, "first", 10.0),
        (Aggregate::Last, "last", 20.0),
        (Aggregate::Count, "count", 360.0),
    ] {
        let b = q.run(&req(summary(&[(CURRENT, Some(a))]), w)).unwrap();
        assert_eq!(col_str(&b, "stat"), strs(&[name]));
        assert_eq!(col_f64(&b, "value"), [Some(value)], "{name}");
        assert_eq!(col_str(&b, "label"), strs(&[""]));
    }
    // A state field counts as its code, a bool as 0 and 1.
    let b = q
        .run(&req(summary(&[(STATE, Some(Aggregate::Last))]), w))
        .unwrap();
    assert_eq!(col_f64(&b, "value"), [Some(4.0)]);
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn summary_respects_only_condition() {
    let q = open_fixture("m3_pose_gap");
    // [10, 50) and [130, 170)
    let c = cond_only_eq(STATE, json!(1));
    let spec = summary(&[(CURRENT, None), (STATE, None)]);
    let b = q
        .run(&req_with(spec, win(&q, 0.0, 180.0), vec![c]))
        .unwrap();
    assert_eq!(stat_of(&b, CURRENT, "count"), 160.0);
    assert_eq!(stat_of(&b, CURRENT, "mean"), 15.0);
    assert_states(&b, &[("EXECUTE", 80.0)]);
    assert_eq!(stat_of(&b, STATE, "count"), 2.0);
    assert_eq!(meta(&b, "rde.rows_in_window"), "365");
    assert_eq!(meta(&b, "rde.rows_after_conditions"), "162");
}

#[test]
fn summary_unknown_field_is_listed_not_error() {
    let q = open_fixture("m3_pose_gap");
    let spec = summary(&[
        ("vesc9_current.data", None),
        (CURRENT, Some(Aggregate::Min)),
        ("vesc1_current.nothing", None),
    ]);
    let b = q.run(&req(spec, win(&q, 0.0, 180.0))).unwrap();
    assert_eq!(b.num_rows(), 1);
    assert_eq!(
        meta(&b, "rde.missing_fields"),
        "vesc9_current.data,vesc1_current.nothing"
    );
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn a_state_from_before_the_window_counts_from_its_start() {
    let q = open_fixture("m3_pose_gap");
    // EXECUTE since 10 s, CANCEL from 50 s; no sample in the first part.
    let b = q
        .run(&req(summary(&[(STATE, None)]), win(&q, 20.0, 60.0)))
        .unwrap();
    assert_states(&b, &[("EXECUTE", 30.0), ("CANCEL", 10.0)]);
    assert_eq!(stat(&b, "count"), 1.0);
    let b = q
        .run(&req(summary(&[(STATE, None)]), win(&q, 20.0, 30.0)))
        .unwrap();
    assert_states(&b, &[("EXECUTE", 10.0)]);
    assert_eq!(stat(&b, "count"), 0.0);
}

#[test]
fn a_silent_topic_is_in_no_state_and_no_value_gives_no_number() {
    let mut t = periodic("t", 1.0);
    // 2.5 s of hold: the silence from 2 to 10 s counts up to 4.5 s.
    t.t_ns = vec![at(0.0), at(1.0), at(2.0), at(10.0)];
    t.cols = vec![
        (
            "ok",
            Col::Bool(vec![Some(true), Some(true), Some(false), None]),
        ),
        (
            "v",
            Col::F64(vec![Some(1.0), Some(f64::NAN), None, Some(f64::INFINITY)]),
        ),
        ("name", Col::Text(vec![Some("a"), None, Some("b"), None])),
        ("list", Col::F64List(vec![vec![1.0]; 4])),
    ];
    let tc = build_session(20.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&req(summary(&[("t.ok", None)]), sec(0.0, 20.0)))
        .unwrap();
    assert_states(&b, &[("false", 2.5), ("true", 2.0)]);
    assert_eq!(stat(&b, "count"), 3.0);

    let b = q
        .run(&req(summary(&[("t.v", None)]), sec(0.0, 20.0)))
        .unwrap();
    assert_eq!(col_f64(&b, "value"), [1.0; 4].map(Some));
    // Nothing in the window: a count of 0, the other values are null.
    let b = q
        .run(&req(summary(&[("t.v", None)]), sec(1.0, 20.0)))
        .unwrap();
    assert_eq!(col_f64(&b, "value"), [None, None, None, Some(0.0)]);
    assert_eq!(meta(&b, "rde.rows_in_window"), "3");

    // Texts and lists are counted.
    let spec = summary(&[("t.name", None), ("t.list", None)]);
    let b = q.run(&req(spec, sec(0.0, 20.0))).unwrap();
    assert_eq!(col_str(&b, "stat"), strs(&["count", "count"]));
    assert_eq!(col_f64(&b, "value"), [2.0, 4.0].map(Some));
}

#[test]
fn a_state_in_a_child_table_is_counted_without_a_time() {
    let mut t = on_change("bus");
    t.t_ns = vec![at(0.0), at(5.0)];
    t.cols = vec![("seq", Col::I64(vec![Some(1), Some(2)]))];
    t.children = vec![ChildSpec {
        field: "data",
        parent_row: vec![0, 0, 1, 1],
        cols: vec![
            (
                "online",
                Col::Bool(vec![Some(true), Some(false), Some(true), Some(true)]),
            ),
            ("load", Col::F64([1.0, 2.0, 3.0, 4.0].map(Some).to_vec())),
        ],
    }];
    let tc = build_session(10.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let spec = summary(&[
        ("bus.data[].online", None),
        ("bus.data[].load", Some(Aggregate::Last)),
    ]);
    let b = q.run(&req(spec, sec(0.0, 10.0))).unwrap();
    assert_eq!(col_str(&b, "stat"), strs(&["count", "last"]));
    assert_eq!(col_f64(&b, "value"), [4.0, 4.0].map(Some));
}

#[test]
fn the_same_field_twice_gives_its_rows_twice_in_the_order_of_y() {
    let q = open_fixture("m3_pose_gap");
    let spec = summary(&[
        (CURRENT, Some(Aggregate::Max)),
        (LINK, Some(Aggregate::Mean)),
        (CURRENT, Some(Aggregate::Min)),
    ]);
    let b = q.run(&req(spec, win(&q, 0.0, 180.0))).unwrap();
    assert_eq!(col_str(&b, "field"), strs(&[CURRENT, LINK, CURRENT]));
    assert_eq!(col_str(&b, "stat"), strs(&["max", "mean", "min"]));
}

#[test]
fn bad_summaries_are_refused() {
    let q = open_fixture("m3_pose_gap");
    let w = win(&q, 0.0, 180.0);
    let error = |spec: ViewSpec| match q.run(&req(spec, w)) {
        Err(QueryError::InvalidRequest(m)) => m,
        other => panic!("not InvalidRequest: {other:?}"),
    };
    let mut split = summary(&[(CURRENT, None)]);
    split.encodings.split = Some(enc(STATE));
    assert_eq!(error(split), "summary_takes_no_split");
    assert_eq!(error(summary(&[("@time", None)])), "time_has_no_statistics");
    error(summary(&[(
        "robot_pose.header.frame_id",
        Some(Aggregate::Max),
    )]));
}
