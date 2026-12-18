//! Conditions with sample and hold: intervals per condition, keep and highlight sets (M2.4).

use rde_model::{
    CondExpr, CondMode, CondOp, Condition, ConditionError, ConditionResult, HIGHLIGHT_ID, Interval,
    KEEP_ID, QueryRequest,
};
use rde_query::SessionQuery;
use rde_query::test_support::*;
use serde_json::{Value, json};

/// Labels of scorpio_interfaces/AutonomyManagerState.
const STATE_LABELS: [(i64, &str); 6] = [
    (0, "IDLE"),
    (1, "EXECUTE"),
    (2, "HALT"),
    (3, "RESUME"),
    (4, "FINISH"),
    (5, "CANCEL"),
];

const STATE: &str = "autonomy_manager_state.state";
const CURRENT: &str = "vesc1_current.data";

/// Samples every `step_s` from `from_s` to `to_s`, both inclusive.
fn times_incl(from_s: f64, to_s: f64, step_s: f64) -> Vec<i64> {
    let n = ((to_s - from_s) / step_s).round() as usize + 1;
    (0..n).map(|i| at(from_s + i as f64 * step_s)).collect()
}

/// autonomy_manager_state (on change): 10 s EXECUTE, 180 s HALT, 240 s EXECUTE, 540 s FINISH.
fn state_topic() -> TopicSpec {
    let mut t = on_change("autonomy_manager_state");
    t.t_ns = vec![at(10.0), at(180.0), at(240.0), at(540.0)];
    t.cols = vec![(
        "state",
        Col::Enum(
            vec![Some(1), Some(2), Some(1), Some(4)],
            STATE_LABELS.to_vec(),
        ),
    )];
    t
}

/// vesc1_current (periodic 0.5 s, hold 1.25 s): 50.0 every 0.5 s from `from_s` to `to_s`.
fn current_topic(from_s: f64, to_s: f64) -> TopicSpec {
    let mut t = periodic("vesc1_current", 0.5);
    t.t_ns = times_incl(from_s, to_s, 0.5);
    t.cols = vec![("data", Col::F64(vec![Some(50.0); t.t_ns.len()]))];
    t
}

/// State and a vesc1_current silent after 100 s; session end 600 s.
fn session() -> TestCache {
    build_session(
        600.0,
        vec![state_topic(), current_topic(0.0, 100.0)],
        vec![],
    )
}

fn query(tc: &TestCache) -> SessionQuery {
    SessionQuery::open(&tc.cache).unwrap()
}

/// The whole session: start to `end_ns + 1`.
fn whole() -> Interval {
    Interval {
        t0_ns: S0,
        t1_ns: at(600.0) + 1,
    }
}

fn window(t0_s: f64, t1_s: f64) -> Interval {
    Interval {
        t0_ns: at(t0_s),
        t1_ns: at(t1_s),
    }
}

fn iv(t0_s: f64, t1_s: f64) -> Interval {
    window(t0_s, t1_s)
}

fn cond(id: &str, field: &str, op: CondOp, value: Value, mode: CondMode) -> Condition {
    Condition {
        id: id.to_string(),
        expr: CondExpr::Compare {
            field: field.to_string(),
            op,
            value,
        },
        min_duration_s: None,
        mode,
        enabled: true,
    }
}

fn highlight(field: &str, op: CondOp, value: Value) -> Condition {
    cond("c1", field, op, value, CondMode::Highlight)
}

/// The intervals of one condition, or its own error.
fn eval(
    q: &SessionQuery,
    cond: Condition,
    window: Interval,
) -> Result<Vec<Interval>, ConditionError> {
    let id = cond.id.clone();
    let results = q.conditions(&[cond], window).unwrap();
    let r = results
        .into_iter()
        .find(|r| r.id == id)
        .expect("result of the condition");
    match r.error {
        None => Ok(r.intervals),
        Some(e) => Err(e),
    }
}

fn ids(results: &[ConditionResult]) -> Vec<&str> {
    results.iter().map(|r| r.id.as_str()).collect()
}

fn intervals_of<'a>(results: &'a [ConditionResult], id: &str) -> &'a [Interval] {
    &results
        .iter()
        .find(|r| r.id == id)
        .unwrap_or_else(|| panic!("result {id} missing"))
        .intervals
}

#[test]
fn enum_condition_by_label_compares_integer() {
    let tc = session();
    let q = query(&tc);
    let by_label = eval(&q, highlight(STATE, CondOp::Eq, json!("HALT")), whole()).unwrap();
    assert_eq!(by_label, vec![iv(180.0, 240.0)]);
    let by_number = eval(&q, highlight(STATE, CondOp::Eq, json!(2)), whole()).unwrap();
    assert_eq!(by_number, by_label);
}

#[test]
fn unknown_enum_label_is_an_error() {
    let tc = session();
    let err = eval(
        &query(&tc),
        highlight(STATE, CondOp::Eq, json!("STOPPED")),
        whole(),
    )
    .unwrap_err();
    assert_eq!(err.code, "unknown_enum_label");
    assert_eq!(
        err.message,
        format!("unknown label STOPPED of enum field {STATE}")
    );
}

#[test]
fn in_operator_with_labels() {
    let tc = session();
    let ivs = eval(
        &query(&tc),
        highlight(STATE, CondOp::In, json!(["HALT", "FINISH"])),
        whole(),
    )
    .unwrap();
    assert_eq!(
        ivs,
        vec![
            iv(180.0, 240.0),
            Interval {
                t0_ns: at(540.0),
                t1_ns: at(600.0) + 1,
            },
        ]
    );
}

#[test]
fn condition_on_silent_periodic_topic_ends_at_last_sample_plus_hold() {
    let tc = session();
    let ivs = eval(
        &query(&tc),
        highlight(CURRENT, CondOp::Gt, json!(40)),
        whole(),
    )
    .unwrap();
    assert_eq!(
        ivs,
        vec![Interval {
            t0_ns: at(0.0),
            t1_ns: at(101.25),
        }]
    );
}

#[test]
fn on_change_state_holds_until_it_changes() {
    let tc = session();
    let ivs = eval(
        &query(&tc),
        highlight(STATE, CondOp::Eq, json!("EXECUTE")),
        whole(),
    )
    .unwrap();
    assert_eq!(ivs, vec![iv(10.0, 180.0), iv(240.0, 540.0)]);
}

#[test]
fn min_duration_drops_short_intervals() {
    let tc = session();
    let mut c = highlight(STATE, CondOp::Eq, json!("EXECUTE"));
    c.min_duration_s = Some(200.0);
    let ivs = eval(&query(&tc), c, whole()).unwrap();
    assert_eq!(ivs, vec![iv(240.0, 540.0)]);
}

#[test]
fn min_duration_is_checked_before_clipping() {
    let tc = session();
    let mut c = highlight(STATE, CondOp::Eq, json!("EXECUTE"));
    c.min_duration_s = Some(200.0);
    let ivs = eval(&query(&tc), c, window(300.0, 400.0)).unwrap();
    assert_eq!(ivs, vec![iv(300.0, 400.0)]);
}

#[test]
fn changed_marks_one_second_by_default() {
    let tc = session();
    let ivs = eval(
        &query(&tc),
        highlight(STATE, CondOp::Changed, Value::Null),
        whole(),
    )
    .unwrap();
    assert_eq!(
        ivs,
        vec![iv(180.0, 181.0), iv(240.0, 241.0), iv(540.0, 541.0)]
    );
}

#[test]
fn changed_value_sets_the_mark_length() {
    let tc = session();
    let ivs = eval(
        &query(&tc),
        highlight(STATE, CondOp::Changed, json!(2.5)),
        whole(),
    )
    .unwrap();
    assert_eq!(
        ivs,
        vec![iv(180.0, 182.5), iv(240.0, 242.5), iv(540.0, 542.5)]
    );
}

#[test]
fn null_values_never_match() {
    // Periodic 1 s (hold 2.5 s), samples at 0..=9 s, null at 3 s and 4 s.
    let mut t = periodic("vesc2_current", 1.0);
    t.t_ns = times_incl(0.0, 9.0, 1.0);
    t.cols = vec![(
        "data",
        Col::F64(
            (0..10)
                .map(|i| if i == 3 || i == 4 { None } else { Some(1.0) })
                .collect(),
        ),
    )];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = query(&tc);
    let gt = eval(
        &q,
        highlight("vesc2_current.data", CondOp::Gt, json!(0)),
        whole(),
    )
    .unwrap();
    assert_eq!(gt, vec![iv(0.0, 3.0), iv(5.0, 11.5)]);
    // != is no exception: a null sample matches no operator.
    let ne = eval(
        &q,
        highlight("vesc2_current.data", CondOp::Ne, json!(7)),
        whole(),
    )
    .unwrap();
    assert_eq!(ne, gt);
}

#[test]
fn child_field_matches_if_any_element_matches() {
    // Two devices per message at 0, 1 and 2 s; device 1 has restart_counter 4 at 1 s.
    let mut t = periodic("rover_can_driver_devices_status", 1.0);
    t.t_ns = vec![at(0.0), at(1.0), at(2.0)];
    t.children = vec![ChildSpec {
        field: "data",
        parent_row: vec![0, 0, 1, 1, 2, 2],
        cols: vec![(
            "restart_counter",
            Col::I64(vec![Some(0), Some(0), Some(0), Some(4), Some(1), Some(0)]),
        )],
    }];
    let tc = build_session(600.0, vec![t], vec![]);
    let ivs = eval(
        &query(&tc),
        highlight(
            "rover_can_driver_devices_status.data[].restart_counter",
            CondOp::Gt,
            json!(3),
        ),
        whole(),
    )
    .unwrap();
    assert_eq!(ivs, vec![iv(1.0, 2.0)]);
}

#[test]
fn only_and_exclude_combine_into_keep() {
    let tc = session();
    let c1 = cond("c1", STATE, CondOp::Eq, json!("EXECUTE"), CondMode::Only);
    let c2 = cond("c2", "@time", CondOp::Ge, json!(300), CondMode::Exclude);
    let results = query(&tc).conditions(&[c1, c2], whole()).unwrap();
    assert_eq!(ids(&results), vec!["c1", "c2", KEEP_ID]);
    assert_eq!(
        intervals_of(&results, "c2"),
        &[Interval {
            t0_ns: at(300.0),
            t1_ns: at(600.0) + 1,
        }]
    );
    assert_eq!(
        intervals_of(&results, KEEP_ID),
        &[iv(10.0, 180.0), iv(240.0, 300.0)]
    );
}

#[test]
fn time_condition_counts_seconds_from_session_start() {
    let tc = session();
    let q = query(&tc);
    let lt = eval(&q, highlight("@time", CondOp::Lt, json!(100.5)), whole()).unwrap();
    assert_eq!(lt, vec![iv(0.0, 100.5)]);
    let gt = eval(&q, highlight("@time", CondOp::Gt, json!(100)), whole()).unwrap();
    assert_eq!(
        gt,
        vec![Interval {
            t0_ns: at(100.0) + 1,
            t1_ns: at(600.0) + 1,
        }]
    );
}

#[test]
fn highlight_is_intersection_within_keep() {
    let tc = session();
    let h1 = cond(
        "h1",
        STATE,
        CondOp::In,
        json!(["EXECUTE", "HALT"]),
        CondMode::Highlight,
    );
    let h2 = cond("h2", "@time", CondOp::Lt, json!(200), CondMode::Highlight);
    let o1 = cond("o1", "@time", CondOp::Ge, json!(100), CondMode::Only);
    let results = query(&tc).conditions(&[h1, h2, o1], whole()).unwrap();
    assert_eq!(ids(&results), vec!["h1", "h2", "o1", KEEP_ID, HIGHLIGHT_ID]);
    assert_eq!(intervals_of(&results, "h1"), &[iv(10.0, 540.0)]);
    assert_eq!(intervals_of(&results, "h2"), &[iv(0.0, 200.0)]);
    assert_eq!(intervals_of(&results, HIGHLIGHT_ID), &[iv(100.0, 200.0)]);
}

#[test]
fn highlight_without_keep_is_the_intersection_of_highlights() {
    let tc = session();
    let h1 = cond(
        "h1",
        STATE,
        CondOp::Eq,
        json!("EXECUTE"),
        CondMode::Highlight,
    );
    let h2 = cond("h2", "@time", CondOp::Lt, json!(200), CondMode::Highlight);
    let results = query(&tc).conditions(&[h1, h2], whole()).unwrap();
    assert_eq!(ids(&results), vec!["h1", "h2", HIGHLIGHT_ID]);
    assert_eq!(intervals_of(&results, HIGHLIGHT_ID), &[iv(10.0, 180.0)]);
}

#[test]
fn disabled_conditions_are_not_returned() {
    let tc = session();
    let mut c = cond("c1", STATE, CondOp::Eq, json!("HALT"), CondMode::Only);
    c.enabled = false;
    // A disabled condition is not evaluated, so a bad one is no error either.
    let mut bad = cond("c2", STATE, CondOp::Eq, json!("STOPPED"), CondMode::Only);
    bad.enabled = false;
    let results = query(&tc).conditions(&[c, bad], whole()).unwrap();
    assert!(results.is_empty(), "{results:?}");
}

#[test]
fn results_are_clipped_to_the_window() {
    let tc = session();
    let c = cond("c1", STATE, CondOp::Eq, json!("EXECUTE"), CondMode::Only);
    let results = query(&tc).conditions(&[c], window(100.0, 300.0)).unwrap();
    assert_eq!(
        intervals_of(&results, "c1"),
        &[iv(100.0, 180.0), iv(240.0, 300.0)]
    );
    assert_eq!(
        intervals_of(&results, KEEP_ID),
        &[iv(100.0, 180.0), iv(240.0, 300.0)]
    );
}

#[test]
fn empty_window_is_an_invalid_request() {
    let tc = session();
    let c = highlight(STATE, CondOp::Eq, json!("HALT"));
    let err = query(&tc)
        .conditions(&[c], window(300.0, 300.0))
        .unwrap_err();
    assert_eq!(err.code(), "invalid_request");
}

#[test]
fn value_of_the_wrong_type_is_bad_value() {
    let tc = session();
    let q = query(&tc);
    let cases = [
        (CURRENT, CondOp::Gt, json!("HALT")),
        (CURRENT, CondOp::In, json!(5)),
        (STATE, CondOp::Eq, json!(1.5)),
        (STATE, CondOp::Changed, json!("x")),
        (STATE, CondOp::Changed, json!(0)),
        ("@time", CondOp::Ge, json!("HALT")),
        ("@time", CondOp::Changed, Value::Null),
    ];
    for (field, op, value) in cases {
        let err = eval(&q, highlight(field, op, value.clone()), whole()).unwrap_err();
        assert_eq!(err.code, "bad_value", "{field} {op:?} {value}: {err:?}");
    }
}

#[test]
fn bool_and_text_fields_compare_by_value() {
    let mut t = on_change("rover_mode");
    t.t_ns = vec![at(10.0), at(20.0), at(30.0)];
    t.cols = vec![
        (
            "armed",
            Col::Bool(vec![Some(false), Some(true), Some(false)]),
        ),
        (
            "name",
            Col::Text(vec![Some("manual"), Some("auto"), Some("manual")]),
        ),
    ];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = query(&tc);
    let armed = eval(
        &q,
        highlight("rover_mode.armed", CondOp::Eq, json!(true)),
        whole(),
    )
    .unwrap();
    assert_eq!(armed, vec![iv(20.0, 30.0)]);
    let auto = eval(
        &q,
        highlight("rover_mode.name", CondOp::Eq, json!("auto")),
        whole(),
    )
    .unwrap();
    assert_eq!(auto, armed);
    let err = eval(
        &q,
        highlight("rover_mode.armed", CondOp::Eq, json!(1)),
        whole(),
    )
    .unwrap_err();
    assert_eq!(err.code, "bad_value", "{err:?}");
}

#[test]
fn whole_list_field_is_bad_value_for_every_operator() {
    let mut t = periodic("scan", 1.0);
    t.t_ns = vec![at(0.0), at(1.0)];
    t.cols = vec![("ranges", Col::F64List(vec![vec![1.0], vec![2.0, 3.0]]))];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = query(&tc);
    for (op, value) in [(CondOp::Gt, json!(0)), (CondOp::Changed, Value::Null)] {
        let err = eval(&q, highlight("scan.ranges", op, value), whole()).unwrap_err();
        assert_eq!(err.code, "bad_value", "{op:?}: {err:?}");
    }
    // One element of the list is a plain number.
    let el = eval(
        &q,
        highlight("scan.ranges[0]", CondOp::Changed, Value::Null),
        whole(),
    )
    .unwrap();
    assert_eq!(el, vec![iv(1.0, 2.0)]);
}

#[test]
fn unknown_field_is_an_error() {
    let tc = session();
    let err = eval(
        &query(&tc),
        highlight("autonomy_manager_state.nope", CondOp::Eq, json!(1)),
        whole(),
    )
    .unwrap_err();
    assert_eq!(err.code, "unknown_field");
}

/// State and a vesc1_current over the whole session.
fn run_session() -> TestCache {
    build_session(
        600.0,
        vec![state_topic(), current_topic(0.0, 600.0)],
        vec![],
    )
}

fn rows_meta(b: &arrow::record_batch::RecordBatch) -> (u64, u64) {
    (
        meta(b, rde_query::meta::ROWS_IN_WINDOW).parse().unwrap(),
        meta(b, rde_query::meta::ROWS_AFTER_CONDITIONS)
            .parse()
            .unwrap(),
    )
}

fn assert_rows_within(req: &QueryRequest, q: &SessionQuery, keep: &[Interval]) {
    let b = q.run(req).unwrap();
    let rows = series(&b, CURRENT);
    assert!(rows.iter().any(|r| r.1.is_some()), "no values left");
    for r in &rows {
        assert!(
            r.1.is_none() || keep.iter().any(|k| k.contains(r.0)),
            "row at {} outside {keep:?}",
            r.0
        );
    }
    let (in_window, after) = rows_meta(&b);
    assert!(after < in_window, "{after} < {in_window}");
}

#[test]
fn run_applies_only_conditions_to_time_series() {
    let tc = run_session();
    let q = query(&tc);
    let mut req = ts_request(&[CURRENT], (0.0, 600.0), 1000);
    req.conditions = vec![cond("c1", STATE, CondOp::Eq, json!("HALT"), CondMode::Only)];
    assert_rows_within(&req, &q, &[iv(180.0, 240.0)]);
}

#[test]
fn view_can_ignore_workspace_conditions() {
    let tc = run_session();
    let q = query(&tc);
    let mut req = ts_request(&[CURRENT], (0.0, 600.0), 1000);
    req.conditions = vec![cond("c1", STATE, CondOp::Eq, json!("HALT"), CondMode::Only)];
    req.view.filters = vec![cond(
        "f1",
        STATE,
        CondOp::Eq,
        json!("EXECUTE"),
        CondMode::Only,
    )];
    req.view.ignore_workspace_conditions = true;
    assert_rows_within(&req, &q, &[iv(10.0, 180.0), iv(240.0, 540.0)]);
    // Without the switch the workspace HALT and the view's EXECUTE leave no time at all.
    req.view.ignore_workspace_conditions = false;
    let b = q.run(&req).unwrap();
    assert!(series(&b, CURRENT).iter().all(|r| r.1.is_none()));
    assert_eq!(rows_meta(&b).1, 0);
}

/// A periodic 1 s topic `probe` with one column `data`, samples at 0, 1, 2, ... s.
fn probe(data: Col, n: usize) -> TestCache {
    let mut t = periodic("probe", 1.0);
    t.t_ns = (0..n).map(|i| at(i as f64)).collect();
    t.cols = vec![("data", data)];
    build_session(600.0, vec![t], vec![])
}

#[test]
fn changed_skips_null_and_nan() {
    let values = vec![Some(1.0), None, Some(1.0), Some(f64::NAN), Some(2.0)];
    let tc = probe(Col::F64(values), 5);
    let ivs = eval(
        &query(&tc),
        highlight("probe.data", CondOp::Changed, Value::Null),
        whole(),
    )
    .unwrap();
    assert_eq!(ivs, [iv(4.0, 5.0)]);
}

#[test]
fn keep_with_only_exclude_conditions() {
    let tc = session();
    let x1 = cond("x1", STATE, CondOp::Eq, json!("HALT"), CondMode::Exclude);
    let x2 = cond("x2", "@time", CondOp::Lt, json!(100), CondMode::Exclude);
    let results = query(&tc)
        .conditions(&[x1, x2], window(50.0, 300.0))
        .unwrap();
    // The window without both.
    assert_eq!(
        intervals_of(&results, KEEP_ID),
        &[iv(100.0, 180.0), iv(240.0, 300.0)]
    );
}

#[test]
fn time_eq_ne_in_conditions() {
    let tc = session();
    let q = query(&tc);
    let point = |s: f64| Interval {
        t0_ns: at(s),
        t1_ns: at(s) + 1,
    };
    let of = |op, value| eval(&q, highlight("@time", op, value), whole()).unwrap();
    assert_eq!(of(CondOp::Eq, json!(10)), [point(10.0)]);
    assert_eq!(
        of(CondOp::Ne, json!(10)),
        [
            iv(0.0, 10.0),
            Interval {
                t0_ns: at(10.0) + 1,
                t1_ns: at(600.0) + 1,
            }
        ]
    );
    // In order and inside the session, whatever the list says.
    assert_eq!(
        of(CondOp::In, json!([20, 10, 700])),
        [point(10.0), point(20.0)]
    );
}

#[test]
fn negative_min_duration_is_bad_value() {
    let tc = session();
    let mut c = highlight(STATE, CondOp::Eq, json!("HALT"));
    c.min_duration_s = Some(-1.0);
    let e = eval(&query(&tc), c, whole()).unwrap_err();
    assert_eq!(e.code, "bad_value");
    assert!(e.message.contains("min_duration_s"), "{}", e.message);
}

#[test]
fn int_above_2_pow_53_against_fractional_target_is_exact() {
    // 2^53 + 1 has no f64: rounded it would equal the target 2^53 (a JSON number with a
    // fraction part, so a float).
    let big = (1_i64 << 53) + 1;
    let tc = probe(
        Col::I64(vec![Some(big - 1), Some(big), Some(5), Some(-5)]),
        4,
    );
    let q = query(&tc);
    let of = |op, value: f64| eval(&q, highlight("probe.data", op, json!(value)), whole()).unwrap();
    let target = 9_007_199_254_740_992.0;
    assert_eq!(of(CondOp::Gt, target), [iv(1.0, 2.0)]);
    assert_eq!(of(CondOp::Eq, target), [iv(0.0, 1.0)]);
    // Fractions, on both sides of zero, and a target beyond every integer.
    assert_eq!(of(CondOp::Gt, 4.5), [iv(0.0, 3.0)]);
    assert_eq!(of(CondOp::Lt, -4.5), [iv(3.0, 5.5)]);
    assert_eq!(of(CondOp::Lt, 1e300), [iv(0.0, 5.5)]);
    assert!(of(CondOp::Lt, -1e300).is_empty());
}
