//! The Table and Events view kinds (M2.5).

use rde_model::{
    Align, AlignMethod, ColumnType, CondExpr, CondMode, CondOp, Condition, Interval, QueryRequest,
    SessionSchema, TimeScope, ViewKind,
};
use rde_query::test_support::*;
use rde_query::{QueryError, QueryOptions, SessionQuery, meta};
use rde_schema::Role;
use serde_json::json;

const STATE_LABELS: [(i64, &str); 6] = [
    (0, "IDLE"),
    (1, "EXECUTE"),
    (2, "HALT"),
    (3, "RESUME"),
    (4, "FINISH"),
    (5, "CANCEL"),
];

/// A request of `kind` with `fields` as Y over `window` (seconds from S0).
fn request(kind: ViewKind, fields: &[&str], window: (f64, f64)) -> QueryRequest {
    let mut req = ts_request(fields, window, 1000);
    req.view.kind = kind;
    req
}

/// vesc1_current (periodic 1 s): `n` samples at 0, 1, 2, ... s with data = i, stamps 0.5 s
/// before the receive time.
fn current(n: usize) -> TopicSpec {
    let mut t = periodic("vesc1_current", 1.0);
    t.t_ns = (0..n).map(|i| at(i as f64)).collect();
    t.stamp_ns = Some(t.t_ns.iter().map(|t| t - 500_000_000).collect());
    t.cols = vec![
        ("data", Col::F64((0..n).map(|i| Some(i as f64)).collect())),
        ("temp", Col::F64(vec![Some(30.0); n])),
    ];
    t
}

fn devices_status() -> TopicSpec {
    let mut t = periodic("rover_can_driver_devices_status", 1.0);
    t.t_ns = vec![at(0.0), at(1.0)];
    t.cols = vec![("count", Col::I64(vec![Some(2), Some(2)]))];
    t.children = vec![ChildSpec {
        field: "data",
        parent_row: vec![0, 0, 1, 1],
        cols: vec![
            (
                "device_name",
                Col::Text(vec![
                    Some("left"),
                    Some("right"),
                    Some("left"),
                    Some("right"),
                ]),
            ),
            (
                "restart_counter",
                Col::I64(vec![Some(0), Some(5), Some(1), Some(5)]),
            ),
        ],
    }];
    t
}

/// autonomy_manager_state (on change): EXECUTE at 10 and 100 s, HALT at 180 s, EXECUTE at 240
/// and 400 s, FINISH at 540 s.
fn state_topic() -> TopicSpec {
    let mut t = on_change("autonomy_manager_state");
    t.t_ns = [10.0, 100.0, 180.0, 240.0, 400.0, 540.0]
        .iter()
        .map(|s| at(*s))
        .collect();
    t.cols = vec![(
        "state",
        Col::Enum(
            vec![Some(1), Some(1), Some(2), Some(1), Some(1), Some(4)],
            STATE_LABELS.to_vec(),
        ),
    )];
    t
}

/// Sets the role of `field` in schema.json (the hand made sessions have no roles).
fn set_role(tc: &TestCache, field: &str, role: Role) {
    let path = tc.cache.schema_path();
    let mut schema: SessionSchema =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let info = schema
        .topics
        .iter_mut()
        .flat_map(|t| t.fields.iter_mut())
        .find(|f| f.field == field)
        .expect("field in schema");
    info.role = Some(role);
    std::fs::write(&path, serde_json::to_string(&schema).unwrap()).unwrap();
}

fn names(b: &arrow::record_batch::RecordBatch) -> Vec<String> {
    b.schema()
        .fields()
        .iter()
        .map(|f| f.name().clone())
        .collect()
}

/// Events rows as (lane, t0, t1, label, value).
type EventTuple = (String, i64, i64, String, Option<i64>);

fn events_of(b: &arrow::record_batch::RecordBatch) -> Vec<EventTuple> {
    let lane = col_str(b, "lane");
    let t0 = col_i64(b, "t0_ns");
    let t1 = col_i64(b, "t1_ns");
    let label = col_str(b, "label");
    let value = col_i64(b, "value");
    (0..b.num_rows())
        .map(|i| {
            (
                lane[i].clone().unwrap(),
                t0[i].unwrap(),
                t1[i].unwrap(),
                label[i].clone().unwrap(),
                value[i],
            )
        })
        .collect()
}

fn ev(lane: &str, t0: i64, t1: i64, label: &str, value: Option<i64>) -> EventTuple {
    (lane.to_string(), t0, t1, label.to_string(), value)
}

// ---- Table ----

#[test]
fn table_returns_rows_in_window_with_row_column() {
    let tc = build_session(600.0, vec![current(10)], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&request(
            ViewKind::Table,
            &["vesc1_current.data"],
            (2.0, 7.0),
        ))
        .unwrap();
    assert_eq!(names(&b), vec!["t_ns", "stamp_ns", "row", "data"]);
    assert_eq!(b.num_rows(), 5);
    assert_eq!(
        col_u64(&b, "row"),
        (2..7).map(Some).collect::<Vec<Option<u64>>>()
    );
    assert_eq!(col_i64(&b, "t_ns")[0], Some(at(2.0)));
    assert_eq!(col_i64(&b, "stamp_ns")[0], Some(at(1.5)));
    assert_eq!(col_f64(&b, "data")[4], Some(6.0));
    assert_eq!(meta(&b, meta::KIND), "table");
    assert_eq!(meta(&b, meta::TRUNCATED), "false");
    assert_eq!(meta(&b, meta::TOTAL_ROWS), "5");
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "5");
}

#[test]
fn table_without_y_shows_every_column_of_the_topic() {
    let tc = build_session(600.0, vec![current(10)], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut req = request(ViewKind::Table, &[], (0.0, 600.0));
    req.view.encodings.tooltip = vec![enc("vesc1_current.temp")];
    let b = q.run(&req).unwrap();
    assert_eq!(names(&b), vec!["t_ns", "stamp_ns", "row", "data", "temp"]);
    assert_eq!(b.num_rows(), 10);
    // Y in Y order.
    let b = q
        .run(&request(
            ViewKind::Table,
            &["vesc1_current.temp", "vesc1_current.data"],
            (0.0, 600.0),
        ))
        .unwrap();
    assert_eq!(names(&b), vec!["t_ns", "stamp_ns", "row", "temp", "data"]);
}

#[test]
fn table_of_two_topics_is_rejected() {
    let tc = build_session(600.0, vec![current(10), state_topic()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let e = q
        .run(&request(
            ViewKind::Table,
            &["vesc1_current.data", "autonomy_manager_state.state"],
            (0.0, 600.0),
        ))
        .unwrap_err();
    assert!(
        matches!(&e, QueryError::InvalidRequest(t) if t == "a table shows one topic"),
        "{e:?}"
    );
}

#[test]
fn table_of_child_fields_reads_child_table() {
    let tc = build_session(600.0, vec![devices_status()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&request(
            ViewKind::Table,
            &[
                "rover_can_driver_devices_status.data[].device_name",
                "rover_can_driver_devices_status.data[].restart_counter",
            ],
            (0.0, 600.0),
        ))
        .unwrap();
    assert_eq!(
        names(&b),
        vec![
            "t_ns",
            "parent_row",
            "idx",
            "device_name",
            "restart_counter"
        ]
    );
    assert_eq!(b.num_rows(), 4);
    assert_eq!(
        col_str(&b, "device_name"),
        vec![
            Some("left".to_string()),
            Some("right".to_string()),
            Some("left".to_string()),
            Some("right".to_string())
        ]
    );
    assert_eq!(col_u32(&b, "idx"), vec![Some(0), Some(1), Some(0), Some(1)]);
    assert_eq!(col_i64(&b, "t_ns")[2], Some(at(1.0)));
}

#[test]
fn table_is_capped_and_says_so() {
    let tc = build_session(600.0, vec![current(10)], vec![]);
    let opts = QueryOptions {
        max_table_rows: 3,
        ..QueryOptions::default()
    };
    let q = SessionQuery::open_with(&tc.cache, opts).unwrap();
    let b = q
        .run(&request(
            ViewKind::Table,
            &["vesc1_current.data"],
            (0.0, 600.0),
        ))
        .unwrap();
    assert_eq!(b.num_rows(), 3);
    assert_eq!(col_u64(&b, "row"), vec![Some(0), Some(1), Some(2)]);
    assert_eq!(meta(&b, meta::TRUNCATED), "true");
    assert_eq!(meta(&b, meta::TOTAL_ROWS), "10");
}

#[test]
fn table_applies_keep_set() {
    let mut t = periodic("vesc1_current", 10.0);
    t.t_ns = (0..60).map(|i| at(i as f64 * 10.0)).collect();
    // Stamps far from the receive time: the keep set matches t_ns (ruling R-M2-15).
    t.stamp_ns = Some(t.t_ns.iter().map(|t| t + 100_000_000_000).collect());
    t.cols = vec![("data", Col::F64((0..60).map(|i| Some(i as f64)).collect()))];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let req = request(ViewKind::Table, &["vesc1_current.data"], (0.0, 600.0));
    let b = table_with_keep(
        &q,
        &req,
        &[Interval {
            t0_ns: at(180.0),
            t1_ns: at(240.0),
        }],
    )
    .unwrap();
    assert_eq!(
        col_i64(&b, "t_ns"),
        vec![
            Some(at(180.0)),
            Some(at(190.0)),
            Some(at(200.0)),
            Some(at(210.0)),
            Some(at(220.0)),
            Some(at(230.0))
        ]
    );
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "60");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "6");
    assert_eq!(meta(&b, meta::TOTAL_ROWS), "6");
}

#[test]
fn table_writes_non_finite_floats_as_null() {
    let mut t = periodic("vesc1_current", 1.0);
    t.t_ns = vec![at(0.0), at(1.0), at(2.0)];
    t.cols = vec![(
        "data",
        Col::F64(vec![Some(f64::NAN), Some(1.0), Some(f64::INFINITY)]),
    )];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&request(
            ViewKind::Table,
            &["vesc1_current.data"],
            (0.0, 600.0),
        ))
        .unwrap();
    assert_eq!(col_f64(&b, "data"), vec![None, Some(1.0), None]);
}

#[test]
fn table_honours_a_pinned_window() {
    let tc = build_session(600.0, vec![current(10)], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut req = request(ViewKind::Table, &["vesc1_current.data"], (0.0, 600.0));
    req.view.time = TimeScope::Pinned(Interval {
        t0_ns: at(1.0),
        t1_ns: at(3.0),
    });
    assert_eq!(q.run(&req).unwrap().num_rows(), 2);
}

// ---- Events ----

#[test]
fn state_bands_carry_enum_labels() {
    let tc = build_session(600.0, vec![state_topic()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let lane = "autonomy_manager_state.state";
    let b = q
        .run(&request(ViewKind::Events, &[lane], (0.0, 600.0)))
        .unwrap();
    assert_eq!(names(&b), vec!["lane", "t0_ns", "t1_ns", "label", "value"]);
    assert_eq!(meta(&b, meta::KIND), "events");
    assert_eq!(
        events_of(&b),
        vec![
            ev(lane, at(10.0), at(180.0), "EXECUTE", Some(1)),
            ev(lane, at(180.0), at(240.0), "HALT", Some(2)),
            ev(lane, at(240.0), at(540.0), "EXECUTE", Some(1)),
            ev(lane, at(540.0), at(600.0), "FINISH", Some(4)),
        ]
    );
}

#[test]
fn state_bands_are_clipped_to_the_window() {
    let tc = build_session(600.0, vec![state_topic()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let lane = "autonomy_manager_state.state";
    let b = q
        .run(&request(ViewKind::Events, &[lane], (200.0, 300.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![
            ev(lane, at(200.0), at(240.0), "HALT", Some(2)),
            ev(lane, at(240.0), at(300.0), "EXECUTE", Some(1)),
        ]
    );
}

#[test]
fn state_bands_are_clipped_to_the_keep_set() {
    let tc = build_session(600.0, vec![state_topic(), current(600)], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let lane = "autonomy_manager_state.state";
    let mut req = request(ViewKind::Events, &[lane], (0.0, 600.0));
    // Two Only conditions: vesc1_current.data in [200, 300), kept time [200, 300) by sample and
    // hold (each sample holds until the next).
    let only = |id: &str, op: CondOp, value: i64| Condition {
        id: id.to_string(),
        expr: CondExpr::Compare {
            field: "vesc1_current.data".to_string(),
            op,
            value: json!(value),
        },
        min_duration_s: None,
        mode: CondMode::Only,
        enabled: true,
    };
    req.conditions = vec![only("c1", CondOp::Ge, 200), only("c2", CondOp::Lt, 300)];
    let b = q.run(&req).unwrap();
    assert_eq!(
        events_of(&b),
        vec![
            ev(lane, at(200.0), at(240.0), "HALT", Some(2)),
            ev(lane, at(240.0), at(300.0), "EXECUTE", Some(1)),
        ]
    );
}

#[test]
fn state_band_ends_at_hold_when_topic_goes_silent() {
    let mut t = periodic("mode", 1.0);
    t.t_ns = (0..=10).map(|i| at(i as f64)).collect();
    t.cols = vec![("value", Col::Enum(vec![Some(2); 11], vec![(2, "AUTO")]))];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&request(ViewKind::Events, &["mode.value"], (0.0, 600.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![ev("mode.value", at(0.0), at(12.5), "AUTO", Some(2))]
    );
}

#[test]
fn state_band_breaks_at_a_silence_in_the_middle() {
    let mut t = periodic("mode", 1.0);
    t.t_ns = vec![at(0.0), at(1.0), at(50.0), at(51.0)];
    t.cols = vec![("value", Col::Bool(vec![Some(true); 4]))];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&request(ViewKind::Events, &["mode.value"], (0.0, 600.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![
            ev("mode.value", at(0.0), at(3.5), "true", Some(1)),
            ev("mode.value", at(50.0), at(53.5), "true", Some(1)),
        ]
    );
}

#[test]
fn state_band_ends_at_a_null_sample_as_the_condition_does() {
    let mut t = on_change("autonomy_manager_state");
    t.t_ns = [10.0, 30.0, 50.0, 70.0, 100.0]
        .iter()
        .map(|s| at(*s))
        .collect();
    t.cols = vec![(
        "state",
        Col::Enum(
            vec![Some(1), Some(1), None, Some(1), Some(2)],
            STATE_LABELS.to_vec(),
        ),
    )];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let lane = "autonomy_manager_state.state";
    let b = q
        .run(&request(ViewKind::Events, &[lane], (0.0, 600.0)))
        .unwrap();
    // The null sample at 50 s has no value: no band from 50 to 70 s.
    assert_eq!(
        events_of(&b),
        vec![
            ev(lane, at(10.0), at(50.0), "EXECUTE", Some(1)),
            ev(lane, at(70.0), at(100.0), "EXECUTE", Some(1)),
            ev(lane, at(100.0), at(600.0), "HALT", Some(2)),
        ]
    );
    // `state == EXECUTE` (M2.4) holds over the same intervals.
    let cond = Condition {
        id: "c1".to_string(),
        expr: CondExpr::Compare {
            field: lane.to_string(),
            op: CondOp::Eq,
            value: json!("EXECUTE"),
        },
        min_duration_s: None,
        mode: CondMode::Highlight,
        enabled: true,
    };
    let whole = Interval {
        t0_ns: at(0.0),
        t1_ns: at(600.0),
    };
    let result = q.conditions(&[cond], whole).unwrap();
    let execute: Vec<(i64, i64)> = events_of(&b)
        .into_iter()
        .filter(|e| e.3 == "EXECUTE")
        .map(|e| (e.1, e.2))
        .collect();
    let held: Vec<(i64, i64)> = result
        .iter()
        .find(|r| r.id == "c1")
        .unwrap()
        .intervals
        .iter()
        .map(|i| (i.t0_ns, i.t1_ns))
        .collect();
    assert_eq!(execute, held);
    // A window starting inside the gap: the sample before the window does not reach into it.
    let b = q
        .run(&request(ViewKind::Events, &[lane], (55.0, 200.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![
            ev(lane, at(70.0), at(100.0), "EXECUTE", Some(1)),
            ev(lane, at(100.0), at(200.0), "HALT", Some(2)),
        ]
    );
}

#[test]
fn float_state_band_ends_at_a_nan_sample() {
    let mut t = on_change("mode");
    t.t_ns = vec![at(0.0), at(10.0), at(20.0)];
    t.cols = vec![(
        "level",
        Col::F64(vec![Some(1.5), Some(f64::NAN), Some(1.5)]),
    )];
    let tc = build_session(30.0, vec![t], vec![]);
    set_role(&tc, "mode.level", Role::State);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&request(ViewKind::Events, &["mode.level"], (0.0, 30.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![
            ev("mode.level", at(0.0), at(10.0), "1.5", None),
            ev("mode.level", at(20.0), at(30.0), "1.5", None),
        ]
    );
}

#[test]
fn counter_markers_skip_null_samples() {
    let mut t = on_change("errors");
    t.t_ns = vec![at(0.0), at(5.0), at(15.0), at(20.0)];
    t.cols = vec![(
        "errors_counter",
        Col::I64(vec![Some(5), None, Some(7), Some(7)]),
    )];
    let tc = build_session(60.0, vec![t], vec![]);
    set_role(&tc, "errors.errors_counter", Role::Counter);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let lane = "errors.errors_counter";
    let b = q
        .run(&request(ViewKind::Events, &[lane], (0.0, 60.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![ev(lane, at(15.0), at(15.0), "+2", Some(7))]
    );
    // The baseline is the last sample with a value, also when a null lies between it and the
    // window.
    let b = q
        .run(&request(ViewKind::Events, &[lane], (10.0, 30.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![ev(lane, at(15.0), at(15.0), "+2", Some(7))]
    );
}

#[test]
fn change_markers_are_capped_per_lane_and_say_so() {
    let mut t = on_change("limits");
    t.t_ns = (0..10).map(|i| at(i as f64)).collect();
    t.cols = vec![("gear", Col::I64((0..10).map(Some).collect()))];
    let tc = build_session(60.0, vec![t], vec![]);
    let opts = QueryOptions {
        max_table_rows: 3,
        ..QueryOptions::default()
    };
    let q = SessionQuery::open_with(&tc.cache, opts).unwrap();
    let req = request(ViewKind::Events, &["limits.gear"], (0.0, 60.0));
    let b = q.run(&req).unwrap();
    assert_eq!(
        col_i64(&b, "t0_ns"),
        vec![Some(at(1.0)), Some(at(2.0)), Some(at(3.0))]
    );
    assert_eq!(meta(&b, meta::TRUNCATED), "true");
    assert_eq!(meta(&b, meta::TOTAL_ROWS), "9");
    // Under the cap nothing is cut.
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q.run(&req).unwrap();
    assert_eq!(b.num_rows(), 9);
    assert_eq!(meta(&b, meta::TRUNCATED), "false");
    assert_eq!(meta(&b, meta::TOTAL_ROWS), "9");
}

#[test]
fn text_bands_are_valued_by_sorted_index() {
    let mut t = on_change("mission");
    t.t_ns = vec![at(0.0), at(10.0), at(20.0)];
    t.cols = vec![(
        "name",
        Col::Text(vec![Some("zeta"), Some("alpha"), Some("zeta")]),
    )];
    let tc = build_session(30.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&request(ViewKind::Events, &["mission.name"], (0.0, 30.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![
            ev("mission.name", at(0.0), at(10.0), "zeta", Some(1)),
            ev("mission.name", at(10.0), at(20.0), "alpha", Some(0)),
            ev("mission.name", at(20.0), at(30.0), "zeta", Some(1)),
        ]
    );
}

#[test]
fn counter_markers_on_increase() {
    let mut t = on_change("errors");
    t.t_ns = vec![at(0.0), at(180.0), at(190.0), at(300.0), at(400.0)];
    t.cols = vec![(
        "errors_counter",
        Col::I64(vec![Some(0), Some(1), Some(1), Some(3), Some(0)]),
    )];
    let tc = build_session(600.0, vec![t], vec![]);
    set_role(&tc, "errors.errors_counter", Role::Counter);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let lane = "errors.errors_counter";
    let b = q
        .run(&request(ViewKind::Events, &[lane], (0.0, 600.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![
            ev(lane, at(180.0), at(180.0), "+1", Some(1)),
            ev(lane, at(300.0), at(300.0), "+2", Some(3)),
            ev(lane, at(400.0), at(400.0), "reset", Some(0)),
        ]
    );
    // The baseline before the window is the previous sample: no marker at the window start.
    let b = q
        .run(&request(ViewKind::Events, &[lane], (250.0, 350.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![ev(lane, at(300.0), at(300.0), "+2", Some(3))]
    );
}

#[test]
fn counter_role_wins_over_enum_type() {
    let mut t = on_change("errors");
    t.t_ns = vec![at(0.0), at(10.0)];
    t.cols = vec![(
        "n",
        Col::Enum(vec![Some(0), Some(2)], vec![(0, "ZERO"), (2, "TWO")]),
    )];
    let tc = build_session(60.0, vec![t], vec![]);
    set_role(&tc, "errors.n", Role::Counter);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&request(ViewKind::Events, &["errors.n"], (0.0, 60.0)))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![ev("errors.n", at(10.0), at(10.0), "+2", Some(2))]
    );
}

#[test]
fn numeric_fields_give_markers_at_changes() {
    let mut t = on_change("limits");
    t.t_ns = vec![at(0.0), at(5.0), at(10.0), at(15.0)];
    t.cols = vec![
        (
            "speed",
            Col::F64(vec![Some(1.5), Some(1.5), Some(2.25), Some(f64::NAN)]),
        ),
        ("gear", Col::I64(vec![Some(1), Some(2), Some(2), Some(1)])),
    ];
    let tc = build_session(60.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&request(
            ViewKind::Events,
            &["limits.speed", "limits.gear"],
            (0.0, 60.0),
        ))
        .unwrap();
    assert_eq!(
        events_of(&b),
        vec![
            ev("limits.speed", at(10.0), at(10.0), "2.25", None),
            ev("limits.gear", at(5.0), at(5.0), "2", Some(2)),
            ev("limits.gear", at(15.0), at(15.0), "1", Some(1)),
        ]
    );
}

#[test]
fn events_of_child_table_fields_are_unsupported() {
    let tc = build_session(600.0, vec![devices_status()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let e = q
        .run(&request(
            ViewKind::Events,
            &["rover_can_driver_devices_status.data[].restart_counter"],
            (0.0, 600.0),
        ))
        .unwrap_err();
    assert_eq!(e.code(), "unsupported");
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn tables_and_events_of_an_ingested_session() {
    let q = open_fixture("v3_basic");
    let schema = q.schema().clone();
    let whole = Interval {
        t0_ns: schema.start_ns,
        t1_ns: schema.end_ns + 1,
    };
    for topic in &schema.topics {
        // Table without Y: every main column of the align base.
        let mut req = request(ViewKind::Table, &[], (0.0, 1.0));
        req.window = whole;
        req.view.align = Some(Align {
            base: topic.entry.clone(),
            method: AlignMethod::Previous,
            tolerance_s: None,
        });
        let b = q.run(&req).unwrap();
        assert_eq!(b.num_rows() as u64, topic.count, "{}", topic.entry);
        assert_eq!(b.num_columns(), 3 + topic.fields.len(), "{}", topic.entry);
        // Events of every main field that is no list.
        let fields: Vec<&str> = topic
            .fields
            .iter()
            .filter(|f| {
                !matches!(
                    f.ty,
                    ColumnType::FloatList | ColumnType::IntList | ColumnType::TextList
                )
            })
            .map(|f| f.field.as_str())
            .collect();
        let mut req = request(ViewKind::Events, &fields, (0.0, 1.0));
        req.window = whole;
        let b = q.run(&req).unwrap();
        let lanes = col_str(&b, "lane");
        assert!(
            lanes.iter().flatten().all(|l| fields.contains(&l.as_str())),
            "{}",
            topic.entry
        );
        // A topic with samples gives at least one band or marker.
        if topic.count > 0 && !fields.is_empty() {
            assert!(b.num_rows() > 0, "no events of {}", topic.entry);
        }
    }
}

#[test]
fn events_tooltip_takes_the_value_at_t0_within_hold() {
    // vesc1_current: periodic 1 s (hold 2.5 s), 0..=179 s, then silent; NaN at 100 s.
    let mut current = current(180);
    if let Col::F64(v) = &mut current.cols[0].1 {
        v[100] = Some(f64::NAN);
        v[10] = Some(1.5);
    }
    let mut note = on_change("note");
    note.t_ns = vec![at(50.0)];
    note.cols = vec![
        ("text", Col::Text(vec![Some("go")])),
        ("flag", Col::Bool(vec![Some(true)])),
    ];
    let mut mode = on_change("mode");
    mode.t_ns = vec![at(0.0)];
    mode.cols = vec![("value", Col::Enum(vec![Some(2)], vec![(2, "AUTO")]))];
    let mut lane = on_change("counter");
    lane.t_ns = vec![at(0.0), at(10.0), at(100.0), at(181.0), at(400.0)];
    lane.cols = vec![(
        "data",
        Col::I64(vec![Some(0), Some(1), Some(2), Some(3), Some(4)]),
    )];
    let tc = build_session(600.0, vec![current, note, mode, lane], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut req = request(ViewKind::Events, &["counter.data"], (5.0, 600.0));
    let tips = ["vesc1_current.data", "note.text", "note.flag", "mode.value"];
    req.view.encodings.tooltip = tips.iter().map(|f| enc(f)).collect();
    let b = q.run(&req).unwrap();
    let of = |field: &str| -> Vec<Option<String>> { col_str(&b, &format!("tooltip:{field}")) };
    let some = |s: &str| Some(s.to_string());
    assert_eq!(
        col_i64(&b, "t0_ns"),
        [10.0, 100.0, 181.0, 400.0].map(|s| Some(at(s)))
    );
    // Its own sample, a NaN (no value), 2 s old (within the hold), beyond the hold.
    assert_eq!(
        of("vesc1_current.data"),
        [some("1.5"), None, some("179"), None]
    );
    // On change: from its first sample on.
    assert_eq!(of("note.text"), [None, some("go"), some("go"), some("go")]);
    assert_eq!(
        of("note.flag"),
        [None, some("true"), some("true"), some("true")]
    );
    assert_eq!(of("mode.value"), vec![some("AUTO"); 4]);
    let schema = b.schema();
    assert!(
        schema
            .field_with_name("tooltip:note.text")
            .unwrap()
            .is_nullable()
    );
}

#[test]
fn events_tooltip_of_a_child_table_field_is_unsupported() {
    let tc = build_session(600.0, vec![state_topic(), devices_status()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut req = request(
        ViewKind::Events,
        &["autonomy_manager_state.state"],
        (0.0, 600.0),
    );
    req.view.encodings.tooltip = vec![enc("rover_can_driver_devices_status.data[].device_name")];
    let e = q.run(&req).unwrap_err();
    assert!(matches!(&e, QueryError::Unsupported(_)), "{e:?}");
}
