//! Opening a session cache: views over every table, typed empty views, field resolution (M2.2).

use rde_model::{ChildTableInfo, ColumnType, FieldInfo, Interval, SessionSchema, TimingClass};
use rde_query::test_support::*;
use rde_query::{QueryError, QueryOptions, SessionQuery, meta};

fn vesc1_current(n: usize) -> TopicSpec {
    let mut t = periodic("vesc1_current", 1.0);
    t.t_ns = (0..n).map(|i| at(i as f64)).collect();
    t.cols = vec![("data", Col::F64((0..n).map(|i| Some(i as f64)).collect()))];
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

#[test]
fn open_creates_views_for_every_table() {
    let tc = build_session(600.0, vec![vesc1_current(3), devices_status()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .run(&ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000))
        .unwrap();
    assert_eq!(b.num_rows(), 3);
    let b = q
        .run(&ts_request(
            &["rover_can_driver_devices_status.data[].restart_counter"],
            (0.0, 600.0),
            1000,
        ))
        .unwrap();
    assert_eq!(b.num_rows(), 4);
    let rows = series(&b, "rover_can_driver_devices_status.data[].restart_counter");
    let values: Vec<Option<f64>> = rows.iter().map(|r| r.1).collect();
    assert_eq!(values, vec![Some(0.0), Some(5.0), Some(1.0), Some(5.0)]);
    assert_eq!(rows[2].0, at(1.0));
}

#[test]
fn open_with_puts_duckdb_files_below_the_cache_root() {
    let tc = build_session(600.0, vec![vesc1_current(3)], vec![]);
    let opts = QueryOptions {
        duckdb_threads: 1,
        duckdb_memory_limit_mib: 256,
        ..QueryOptions::default()
    };
    let q = SessionQuery::open_with(&tc.cache, opts).unwrap();
    let root = tc.cache.dir.parent().unwrap().parent().unwrap();
    assert!(root.join("tmp/duckdb").is_dir());
    assert!(root.join("tmp/duckdb-home").is_dir());
    let clone = q.try_clone().unwrap();
    let b = clone
        .run(&ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000))
        .unwrap();
    assert_eq!(b.num_rows(), 3);
    assert_eq!(clone.schema().topics.len(), 1);
}

#[test]
fn query_options_defaults() {
    let o = QueryOptions::default();
    assert_eq!(o.max_points_per_series, 5000);
    assert_eq!(o.max_table_rows, 100_000);
    assert_eq!(o.duckdb_threads, 0);
    assert_eq!(o.duckdb_memory_limit_mib, 2048);
}

fn cancel_path() -> TopicSpec {
    let mut t = on_change("path_planner_cancel_path");
    t.cols = vec![("structure_needs_at_least_one_member", Col::I64(Vec::new()))];
    t
}

#[test]
fn topic_with_zero_records_opens_as_empty_view() {
    // path_planner_cancel_path in schema with count 0 and one Int field, a 0 row parquet file as
    // M1.12 writes it; the same again with that file deleted (typed empty view). The field
    // exists in this hand made schema only: M1 gives the real std_msgs/Empty no fields.
    let field = "path_planner_cancel_path.structure_needs_at_least_one_member";
    let tc = build_session(600.0, vec![cancel_path()], vec![]);
    let topic = &SessionQuery::open(&tc.cache).unwrap().schema().topics[0].clone();
    assert_eq!(topic.count, 0);
    assert_eq!(topic.timing.class, TimingClass::OnChange);
    assert!(tc.cache.table_path("path_planner_cancel_path").exists());
    for deleted in [false, true] {
        if deleted {
            std::fs::remove_file(tc.cache.table_path("path_planner_cancel_path")).unwrap();
        }
        let q = SessionQuery::open(&tc.cache).unwrap();
        let b = q.run(&ts_request(&[field], (0.0, 600.0), 1000)).unwrap();
        assert_eq!(b.num_rows(), 0);
        assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "0");
    }
}

#[test]
fn unknown_field_is_an_error() {
    let tc = build_session(600.0, vec![vesc1_current(3)], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let e = q
        .run(&ts_request(&["vesc1_current.nope"], (0.0, 600.0), 1000))
        .unwrap_err();
    assert!(
        matches!(&e, QueryError::UnknownField(f) if f == "vesc1_current.nope"),
        "{e:?}"
    );
    assert_eq!(e.code(), "unknown_field");
    let e = q
        .run(&ts_request(&["nope.data"], (0.0, 600.0), 1000))
        .unwrap_err();
    assert!(
        matches!(&e, QueryError::UnknownEntry(n) if n == "nope"),
        "{e:?}"
    );
    assert_eq!(e.code(), "unknown_entry");
    let e = q
        .run(&ts_request(&["vesc1_current"], (0.0, 600.0), 1000))
        .unwrap_err();
    assert_eq!(e.code(), "unknown_field");
}

/// Adds the child tables "o__a" (field "o.a[]") and "o__a__b" (field "o.a[].b[]", column "v")
/// to schema.json, without files: a missing child file opens as a typed empty view.
fn add_second_level_child(cache: &rde_ingest::SessionCache) {
    let path = cache.schema_path();
    let mut schema: SessionSchema =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let info = |field: &str, column: &str| FieldInfo {
        field: field.to_string(),
        column: column.to_string(),
        ty: ColumnType::Int,
        unit: None,
        label: None,
        enum_labels: None,
        role: None,
        derived: false,
        min: None,
        max: None,
        null_count: 0,
    };
    schema.topics[0].children = vec![
        ChildTableInfo {
            table: "o__a".to_string(),
            field: "o.a[]".to_string(),
            fields: vec![info("o.a[].k", "k")],
            position: 0,
            element_key: None,
        },
        ChildTableInfo {
            table: "o__a__b".to_string(),
            field: "o.a[].b[]".to_string(),
            fields: vec![info("o.a[].b[].v", "v")],
            position: 0,
            element_key: None,
        },
    ];
    std::fs::write(&path, serde_json::to_string(&schema).unwrap()).unwrap();
}

#[test]
fn second_level_child_field_is_a_typed_error() {
    // A hand made second level child table "o__a__b" (field "o.a[].b[]"): queries read main and
    // first level child tables only (R-M2-4).
    let mut t = periodic("o", 1.0);
    t.t_ns = vec![at(0.0)];
    t.cols = vec![("n", Col::I64(vec![Some(1)]))];
    let tc = build_session(600.0, vec![t], vec![]);
    add_second_level_child(&tc.cache);
    let q = SessionQuery::open(&tc.cache).unwrap();
    // The first level child table works.
    assert_eq!(
        q.run(&ts_request(&["o.a[].k"], (0.0, 600.0), 1000))
            .unwrap()
            .num_rows(),
        0
    );
    let e = q
        .run(&ts_request(&["o.a[].b[].v"], (0.0, 600.0), 1000))
        .unwrap_err();
    assert!(
        matches!(&e, QueryError::Unsupported(text) if text.contains("o.a[].b[].v")),
        "{e:?}"
    );
    assert_eq!(e.code(), "unsupported");
}

#[test]
fn bad_requests_are_typed_errors() {
    let tc = build_session(600.0, vec![vesc1_current(3)], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000);
    req.pixel_width = 0;
    assert_eq!(q.run(&req).unwrap_err().code(), "invalid_request");
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000);
    req.window = Interval {
        t0_ns: at(5.0),
        t1_ns: at(5.0),
    };
    assert_eq!(q.run(&req).unwrap_err().code(), "invalid_request");
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000);
    req.view.time = rde_model::TimeScope::Pinned(Interval {
        t0_ns: at(9.0),
        t1_ns: at(1.0),
    });
    assert_eq!(q.run(&req).unwrap_err().code(), "invalid_request");
}

#[test]
fn later_kinds_are_unsupported_and_conditions_apply() {
    let tc = build_session(600.0, vec![vesc1_current(3)], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000);
    req.view.kind = rde_model::ViewKind::Scene3d;
    let e = q.run(&req).unwrap_err();
    assert!(
        matches!(&e, QueryError::Unsupported(t) if t == "scene3d has no query, see /voxels and /scene"),
        "{e:?}"
    );
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000);
    req.conditions = vec![rde_model::Condition {
        id: "c1".to_string(),
        expr: rde_model::CondExpr::Compare {
            field: "vesc1_current.data".to_string(),
            op: rde_model::CondOp::Gt,
            value: serde_json::json!(1.0),
        },
        min_duration_s: None,
        mode: rde_model::CondMode::Only,
        enabled: true,
    }];
    // An enabled condition is applied (M2.4): only the sample at 2 s has data > 1.
    let b = q.run(&req).unwrap();
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "3");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "1");
    // A disabled condition is not an effective condition.
    req.conditions[0].enabled = false;
    assert_eq!(q.run(&req).unwrap().num_rows(), 3);
}

#[test]
fn frame_of_one_topic_has_a_column_per_field() {
    let mut t = vesc1_current(5);
    t.cols.push((
        "temp",
        Col::F64((0..5).map(|i| Some(10.0 * i as f64)).collect()),
    ));
    let tc = build_session(600.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let req = ts_request(
        &["vesc1_current.data", "vesc1_current.temp"],
        (1.0, 4.0),
        100,
    );
    let b = frame(&q, &req.view, (1.0, 4.0));
    assert_eq!(
        col_i64(&b, "t_ns"),
        vec![Some(at(1.0)), Some(at(2.0)), Some(at(3.0))]
    );
    assert_eq!(value_at(&b, "vesc1_current.temp", at(2.0)), Some(20.0));
    assert_eq!(meta(&b, meta::BASE_ENTRY), "vesc1_current");
    assert_eq!(meta(&b, meta::UNMATCHED_SERIES), "[]");
}
