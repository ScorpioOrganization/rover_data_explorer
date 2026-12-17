//! Raw records of a topic and the value tree of one record (M2.5).

use rde_model::Interval;
use rde_query::test_support::*;
use rde_query::{SessionQuery, meta};
use serde_json::json;

fn window(t0_s: f64, t1_s: f64) -> Interval {
    Interval {
        t0_ns: at(t0_s),
        t1_ns: at(t1_s),
    }
}

fn names(b: &arrow::record_batch::RecordBatch) -> Vec<String> {
    b.schema()
        .fields()
        .iter()
        .map(|f| f.name().clone())
        .collect()
}

/// vesc1_current (periodic 1 s): 10 samples, received in reverse file order for rows 8 and 9.
fn current() -> TopicSpec {
    let mut t = periodic("vesc1_current", 1.0);
    t.t_ns = (0..10).map(|i| at(i as f64)).collect();
    t.t_ns.swap(8, 9);
    t.cols = vec![("data", Col::F64((0..10).map(|i| Some(i as f64)).collect()))];
    t
}

fn robot_pose() -> TopicSpec {
    let mut t = periodic("robot_pose", 0.1);
    t.t_ns = vec![at(1.0), at(1.1)];
    t.stamp_ns = Some(vec![at(0.9), at(1.0)]);
    t.cols = vec![
        ("header.frame_id", Col::Text(vec![Some("map"), Some("map")])),
        ("pose.position.x", Col::F64(vec![Some(1.0), Some(f64::NAN)])),
        (
            "pose.position.y",
            Col::F64(vec![Some(2.0), Some(f64::NEG_INFINITY)]),
        ),
        (
            "pose.position.z",
            Col::F64(vec![Some(0.0), Some(f64::INFINITY)]),
        ),
    ];
    t
}

fn devices_status() -> TopicSpec {
    let mut t = periodic("rover_can_driver_devices_status", 1.0);
    t.t_ns = vec![at(0.0), at(1.0)];
    t.cols = vec![("count", Col::I64(vec![Some(2), Some(0)]))];
    t.children = vec![ChildSpec {
        field: "data",
        // Elements of row 0 in file order; row 1 has none.
        parent_row: vec![0, 0],
        cols: vec![
            ("device_name", Col::Text(vec![Some("left"), Some("right")])),
            ("restart_counter", Col::I64(vec![Some(0), Some(5)])),
            ("temps", Col::F64List(vec![vec![20.5, 21.0], vec![]])),
        ],
    }];
    t
}

fn empty_topic() -> TopicSpec {
    let mut t = on_change("path_planner_cancel_path");
    t.cols = vec![("data", Col::Bool(vec![]))];
    t
}

#[test]
fn records_pages_in_time_order() {
    let tc = build_session(600.0, vec![current()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .records("vesc1_current", window(0.0, 600.0), 4, 4)
        .unwrap();
    assert_eq!(names(&b), vec!["row", "t_ns", "stamp_ns", "data"]);
    assert_eq!(col_u64(&b, "row"), vec![Some(4), Some(5), Some(6), Some(7)]);
    // Rows 8 and 9 come in receive time order: row 9 first.
    let b = q
        .records("vesc1_current", window(0.0, 600.0), 4, 8)
        .unwrap();
    assert_eq!(col_u64(&b, "row"), vec![Some(9), Some(8)]);
    // The window applies to t_ns.
    let b = q
        .records("vesc1_current", window(2.0, 4.0), 100, 0)
        .unwrap();
    assert_eq!(col_u64(&b, "row"), vec![Some(2), Some(3)]);
}

#[test]
fn records_metadata_counts_the_rows_of_the_window() {
    let tc = build_session(600.0, vec![current()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .records("vesc1_current", window(0.0, 600.0), 4, 4)
        .unwrap();
    assert_eq!(b.num_rows(), 4);
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "10");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "10");
    let b = q.records("vesc1_current", window(2.0, 7.0), 2, 0).unwrap();
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "5");
}

#[test]
fn records_limit_above_10000_is_rejected() {
    let tc = build_session(600.0, vec![current()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let e = q
        .records("vesc1_current", window(0.0, 600.0), 10_001, 0)
        .unwrap_err();
    assert_eq!(e.code(), "invalid_request");
    assert!(
        q.records("vesc1_current", window(0.0, 600.0), 10_000, 0)
            .is_ok()
    );
    let e = q.records("nope", window(0.0, 600.0), 10, 0).unwrap_err();
    assert_eq!(e.code(), "unknown_entry");
}

#[test]
fn record_tree_rebuilds_nested_value() {
    let tc = build_session(600.0, vec![robot_pose()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let tree = q.record_tree("robot_pose", 0).unwrap();
    assert_eq!(tree.entry, "robot_pose");
    assert_eq!(tree.row, 0);
    assert_eq!(tree.t_ns, at(1.0));
    assert_eq!(tree.stamp_ns, Some(at(0.9)));
    assert_eq!(tree.format, "rdm-yaml-v3");
    assert_eq!(
        tree.value,
        json!({"header":{"frame_id":"map"},"pose":{"position":{"x":1.0,"y":2.0,"z":0.0}}})
    );
    // Fields in FieldInfo order.
    let text = serde_json::to_string(&tree.value).unwrap();
    assert!(text.find("header").unwrap() < text.find("pose").unwrap());
    assert!(text.find("\"x\"").unwrap() < text.find("\"y\"").unwrap());
}

#[test]
fn record_tree_includes_child_rows_in_index_order() {
    let tc = build_session(600.0, vec![devices_status()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let tree = q.record_tree("rover_can_driver_devices_status", 0).unwrap();
    assert_eq!(
        tree.value,
        json!({
            "count": 2,
            "data": [
                {"device_name": "left", "restart_counter": 0, "temps": [20.5, 21.0]},
                {"device_name": "right", "restart_counter": 5, "temps": []}
            ]
        })
    );
    // A record without elements has an empty array.
    let tree = q.record_tree("rover_can_driver_devices_status", 1).unwrap();
    assert_eq!(tree.value, json!({"count": 0, "data": []}));
    assert_eq!(tree.stamp_ns, None);
}

/// The keys of a JSON object in their serialized order.
fn keys(v: &serde_json::Value) -> Vec<String> {
    v.as_object().unwrap().keys().cloned().collect()
}

#[test]
fn record_tree_keeps_field_info_order_next_to_arrays() {
    let mut t = periodic("o", 1.0);
    t.t_ns = vec![at(0.0)];
    // FieldInfo order is not alphabetical: b, a.y, a.x.
    t.cols = vec![
        ("b", Col::I64(vec![Some(1)])),
        ("a.y", Col::I64(vec![Some(2)])),
        ("a.x", Col::I64(vec![Some(3)])),
    ];
    t.children = vec![ChildSpec {
        field: "list",
        parent_row: vec![0],
        cols: vec![("v", Col::I64(vec![Some(4)]))],
    }];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let tree = q.record_tree("o", 0).unwrap();
    // The test cache puts a child table after the fields (position 2).
    assert_eq!(keys(&tree.value), vec!["b", "a", "list"]);
    assert_eq!(keys(&tree.value["a"]), vec!["y", "x"]);
    let text = serde_json::to_string(&tree.value).unwrap();
    assert_eq!(text, r#"{"b":1,"a":{"y":2,"x":3},"list":[{"v":4}]}"#);
}

/// Sets the position of a child table in schema.json.
fn set_position(tc: &TestCache, field: &str, position: u32) {
    use rde_model::SessionSchema;

    let path = tc.cache.schema_path();
    let mut schema: SessionSchema =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let child = schema.topics[0]
        .children
        .iter_mut()
        .find(|c| c.field == field)
        .unwrap();
    child.position = position;
    std::fs::write(&path, serde_json::to_string(&schema).unwrap()).unwrap();
}

#[test]
fn record_tree_places_a_child_array_at_its_position() {
    let list = |field| ChildSpec {
        field,
        parent_row: vec![0],
        cols: vec![("v", Col::I64(vec![Some(4)]))],
    };
    let mut t = periodic("o", 1.0);
    t.t_ns = vec![at(0.0)];
    // The message: first[], a { y, inner[], x }, null_one, list[], b.
    t.cols = vec![
        ("a.y", Col::I64(vec![Some(2)])),
        ("a.x", Col::I64(vec![Some(3)])),
        ("null_one", Col::I64(vec![None])),
        ("b", Col::I64(vec![Some(1)])),
    ];
    t.children = vec![list("first"), list("a.inner"), list("list")];
    let tc = build_session(600.0, vec![t], vec![]);
    set_position(&tc, "o.first[]", 0);
    set_position(&tc, "o.a.inner[]", 1);
    set_position(&tc, "o.list[]", 3);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let tree = q.record_tree("o", 0).unwrap();
    // `null_one` is left out, and still counts as the field before the list.
    assert_eq!(keys(&tree.value), vec!["first", "a", "list", "b"]);
    assert_eq!(keys(&tree.value["a"]), vec!["y", "inner", "x"]);
}

#[test]
fn an_object_that_holds_only_a_list_does_not_move_the_lists_after_it() {
    let list = |field| ChildSpec {
        field,
        parent_row: vec![0],
        cols: vec![("v", Col::I64(vec![Some(4)]))],
    };
    let mut t = periodic("o", 1.0);
    t.t_ns = vec![at(0.0)];
    // The message: a, joints { data[] }, hosts[], b, tail { data[] }.
    t.cols = vec![
        ("a", Col::I64(vec![Some(1)])),
        ("b", Col::I64(vec![Some(2)])),
    ];
    t.children = vec![list("joints.data"), list("hosts"), list("tail.data")];
    let tc = build_session(600.0, vec![t], vec![]);
    set_position(&tc, "o.joints.data[]", 0);
    set_position(&tc, "o.hosts[]", 2);
    set_position(&tc, "o.tail.data[]", 0);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let tree = q.record_tree("o", 0).unwrap();
    assert_eq!(keys(&tree.value), vec!["a", "joints", "hosts", "b", "tail"]);
}

#[test]
fn record_tree_places_a_second_level_array_at_its_position() {
    let mut t = periodic("o", 1.0);
    t.t_ns = vec![at(0.0)];
    t.cols = vec![("n", Col::I64(vec![Some(2)]))];
    t.children = vec![ChildSpec {
        field: "a",
        parent_row: vec![0, 0],
        cols: vec![("k", Col::I64(vec![Some(1), Some(2)]))],
    }];
    let tc = build_session(600.0, vec![t], vec![]);
    add_second_level_child(&tc);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let tree = q.record_tree("o", 0).unwrap();
    // `o.a[].b[]` has position 0: before `k`.
    assert_eq!(keys(&tree.value["a"][0]), vec!["b", "k"]);
    assert_eq!(keys(&tree.value["a"][1]), vec!["b", "k"]);
}

#[test]
fn record_tree_writes_non_finite_as_strings() {
    let tc = build_session(600.0, vec![robot_pose()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let tree = q.record_tree("robot_pose", 1).unwrap();
    assert_eq!(
        tree.value["pose"]["position"],
        json!({"x": "nan", "y": "-inf", "z": "inf"})
    );
}

#[test]
fn record_tree_of_unknown_row_is_rejected() {
    let tc = build_session(600.0, vec![robot_pose()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let e = q.record_tree("robot_pose", 2).unwrap_err();
    assert_eq!(e.code(), "invalid_request");
}

#[test]
fn records_of_zero_record_topic_is_empty() {
    let tc = build_session(600.0, vec![empty_topic()], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .records("path_planner_cancel_path", window(0.0, 600.0), 100, 0)
        .unwrap();
    assert_eq!(b.num_rows(), 0);
    assert_eq!(names(&b), vec!["row", "t_ns", "stamp_ns", "data"]);
}

/// Writes the second level child table `o__a__b` (field `o.a[].b[]`, column `v`) of row 0:
/// element 0 of `a` has b = [10, 11], element 1 has none, and registers it in schema.json.
fn add_second_level_child(tc: &TestCache) {
    use std::sync::Arc;

    use arrow::array::{ArrayRef, Int64Array, UInt32Array, UInt64Array};
    use parquet::arrow::ArrowWriter;
    use rde_model::{ChildTableInfo, ColumnType, FieldInfo, SessionSchema};

    let columns: Vec<(&str, ArrayRef)> = vec![
        ("parent_row", Arc::new(UInt64Array::from(vec![0u64, 0]))),
        ("t_ns", Arc::new(Int64Array::from(vec![at(0.0), at(0.0)]))),
        ("idx", Arc::new(UInt32Array::from(vec![1u32, 0]))),
        ("parent_idx", Arc::new(UInt32Array::from(vec![0u32, 0]))),
        ("v", Arc::new(Int64Array::from(vec![11i64, 10]))),
    ];
    let batch = arrow::record_batch::RecordBatch::try_from_iter(columns).unwrap();
    let file = std::fs::File::create(tc.cache.table_path("o__a__b")).unwrap();
    let mut w = ArrowWriter::try_new(file, batch.schema(), None).unwrap();
    w.write(&batch).unwrap();
    w.close().unwrap();

    let path = tc.cache.schema_path();
    let mut schema: SessionSchema =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    schema.topics[0].children.push(ChildTableInfo {
        table: "o__a__b".to_string(),
        field: "o.a[].b[]".to_string(),
        fields: vec![FieldInfo {
            field: "o.a[].b[].v".to_string(),
            column: "v".to_string(),
            ty: ColumnType::Int,
            unit: None,
            label: None,
            enum_labels: None,
            role: None,
            derived: false,
            min: None,
            max: None,
            null_count: 0,
        }],
        position: 0,
        element_key: None,
    });
    std::fs::write(&path, serde_json::to_string(&schema).unwrap()).unwrap();
}

#[test]
fn record_tree_nests_second_level_child_rows_in_their_elements() {
    let mut t = periodic("o", 1.0);
    t.t_ns = vec![at(0.0)];
    t.cols = vec![("n", Col::I64(vec![Some(2)]))];
    t.children = vec![ChildSpec {
        field: "a",
        parent_row: vec![0, 0],
        cols: vec![("k", Col::I64(vec![Some(1), Some(2)]))],
    }];
    let tc = build_session(600.0, vec![t], vec![]);
    add_second_level_child(&tc);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let tree = q.record_tree("o", 0).unwrap();
    assert_eq!(
        tree.value,
        json!({"n": 2, "a": [{"k": 1, "b": [{"v": 10}, {"v": 11}]}, {"k": 2, "b": []}]})
    );
}

#[test]
fn every_record_of_an_ingested_session_rebuilds() {
    let q = open_fixture("v3_basic");
    let topics = q.schema().topics.clone();
    let whole = Interval {
        t0_ns: q.schema().start_ns,
        t1_ns: q.schema().end_ns + 1,
    };
    for topic in topics.iter().filter(|t| t.count > 0) {
        let b = q.records(&topic.entry, whole, 10_000, 0).unwrap();
        assert_eq!(
            b.num_rows() as u64,
            topic.count.min(10_000),
            "{}",
            topic.entry
        );
        let tree = q.record_tree(&topic.entry, 0).unwrap();
        assert!(tree.value.is_object(), "{}", topic.entry);
    }
    let entries: Vec<String> = topics.iter().map(|t| t.entry.clone()).collect();
    let b = q.availability(&entries, whole, 100).unwrap();
    assert_eq!(b.num_rows(), entries.len() * 100);
    assert!(q.timeline_events(whole).is_ok());
}
