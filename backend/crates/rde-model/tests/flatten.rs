//! The Flattener: value trees to Arrow main and child tables.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use arrow::array::{
    Array, BooleanArray, Float64Array, Int64Array, ListArray, StringArray, UInt32Array, UInt64Array,
};
use arrow::compute::concat_batches;
use arrow::datatypes::DataType;
use arrow::record_batch::RecordBatch;
use rde_formats::{RawRecord, Value};
use rde_model::{ColumnType, FieldInfo, FlattenOutput, Flattener, TopicNote};
use rde_schema::{Registry, Resolution, ResolvedBy, Role, Semantics, parse_msg};
use serde_json::json;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn vendored() -> &'static (Registry, Semantics) {
    static CELL: OnceLock<(Registry, Semantics)> = OnceLock::new();
    CELL.get_or_init(|| {
        (
            Registry::load(&repo_root().join("schemas/msgs")).unwrap(),
            Semantics::load(&repo_root().join("schemas/semantics")).unwrap(),
        )
    })
}

fn custom_registry(types: &[(&str, &str)]) -> Registry {
    Registry::from_types(
        types
            .iter()
            .map(|(name, text)| parse_msg(name, text, "test.msg").unwrap())
            .collect(),
    )
    .unwrap()
}

fn resolved(full_type: &str) -> Resolution {
    Resolution {
        full_type: Some(full_type.to_string()),
        how: ResolvedBy::HeaderName,
    }
}

fn unresolved() -> Resolution {
    Resolution {
        full_type: None,
        how: ResolvedBy::Unresolved,
    }
}

fn map(fields: Vec<(&str, Value)>) -> Value {
    Value::Map(
        fields
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

fn text(s: &str) -> Value {
    Value::Text(s.to_string())
}

fn rec(recv_ns: i64, value: Value) -> RawRecord {
    RawRecord { recv_ns, value }
}

fn time(sec: i64, nanosec: i64) -> Value {
    map(vec![
        ("sec", Value::Int(sec)),
        ("nanosec", Value::Int(nanosec)),
    ])
}

fn header(sec: i64, nanosec: i64) -> Value {
    map(vec![
        ("stamp", time(sec, nanosec)),
        ("frame_id", text("map")),
    ])
}

fn pose(x: f64) -> Value {
    map(vec![
        (
            "position",
            map(vec![
                ("x", Value::Float(x)),
                ("y", Value::Float(2.0)),
                ("z", Value::Float(3.0)),
            ]),
        ),
        (
            "orientation",
            map(vec![
                ("x", Value::Float(0.0)),
                ("y", Value::Float(0.0)),
                ("z", Value::Float(0.0)),
                ("w", Value::Float(1.0)),
            ]),
        ),
    ])
}

fn pose_stamped(x: f64) -> Value {
    map(vec![
        ("header", header(1_774_131_639, 801_467_370)),
        ("pose", pose(x)),
    ])
}

fn flatten(entry: &str, res: Resolution, records: &[RawRecord]) -> FlattenOutput {
    let (registry, semantics) = vendored();
    let mut f = Flattener::new(entry, res, registry, semantics);
    for r in records {
        f.push(r);
    }
    f.finish()
}

fn flatten_with(
    registry: &Registry,
    entry: &str,
    res: Resolution,
    records: &[RawRecord],
) -> FlattenOutput {
    let (_, semantics) = vendored();
    let mut f = Flattener::new(entry, res, registry, semantics);
    for r in records {
        f.push(r);
    }
    f.finish()
}

/// All batches of one table as a single batch.
fn table(out: &FlattenOutput, name: &str) -> RecordBatch {
    let batches: Vec<&RecordBatch> = out
        .tables
        .iter()
        .filter(|(n, _)| n == name)
        .map(|(_, b)| b)
        .collect();
    assert!(!batches.is_empty(), "no table {name}");
    concat_batches(&batches[0].schema(), batches).unwrap()
}

fn column_names(batch: &RecordBatch) -> Vec<String> {
    batch
        .schema()
        .fields()
        .iter()
        .map(|f| f.name().clone())
        .collect()
}

fn col<'a, T: 'static>(batch: &'a RecordBatch, name: &str) -> &'a T {
    batch
        .column_by_name(name)
        .unwrap_or_else(|| panic!("no column {name} in {:?}", column_names(batch)))
        .as_any()
        .downcast_ref::<T>()
        .unwrap_or_else(|| {
            panic!(
                "column {name} has type {:?}",
                batch.column_by_name(name).unwrap().data_type()
            )
        })
}

fn field<'a>(fields: &'a [FieldInfo], name: &str) -> &'a FieldInfo {
    fields
        .iter()
        .find(|f| f.field == name)
        .unwrap_or_else(|| panic!("no field {name}"))
}

fn note<'a>(notes: &'a [TopicNote], code: &str) -> Option<&'a TopicNote> {
    notes.iter().find(|n| n.code == code)
}

#[test]
fn pose_stamped_main_table() {
    let records = [
        rec(1_000, pose_stamped(1.5)),
        rec(2_000, pose_stamped(-0.5)),
        rec(3_000, pose_stamped(4.0)),
    ];
    let out = flatten(
        "robot_pose",
        resolved("geometry_msgs/PoseStamped"),
        &records,
    );
    assert_eq!(out.tables.len(), 1);
    assert_eq!(out.tables[0].0, "robot_pose");
    let t = table(&out, "robot_pose");
    assert_eq!(&column_names(&t)[..3], ["row", "t_ns", "stamp_ns"]);
    assert_eq!(t.num_rows(), 3);
    assert_eq!(col::<UInt64Array>(&t, "row").values().to_vec(), [0, 1, 2]);
    assert_eq!(
        col::<Int64Array>(&t, "t_ns").values().to_vec(),
        [1_000, 2_000, 3_000]
    );
    assert_eq!(
        col::<Int64Array>(&t, "stamp_ns").value(0),
        1_774_131_639 * 1_000_000_000 + 801_467_370
    );
    assert_eq!(
        col::<Float64Array>(&t, "pose.position.x").values().to_vec(),
        [1.5, -0.5, 4.0]
    );

    let topic = &out.topic;
    assert_eq!(topic.entry, "robot_pose");
    assert_eq!(
        topic.full_type.as_deref(),
        Some("geometry_msgs/PoseStamped")
    );
    assert_eq!(topic.short_type.as_deref(), Some("PoseStamped"));
    assert_eq!(topic.resolved_by, ResolvedBy::HeaderName);
    assert_eq!(topic.count, 3);
    assert_eq!(topic.first_ns, Some(1_000));
    assert_eq!(topic.last_ns, Some(3_000));
    assert!(topic.has_stamp);
    assert!(topic.children.is_empty());
    let x = field(&topic.fields, "robot_pose.pose.position.x");
    assert_eq!(x.column, "pose.position.x");
    assert_eq!(x.ty, ColumnType::Float);
    assert_eq!(x.unit.as_deref(), Some("m"));
    assert_eq!(x.role, Some(Role::PositionX));
    assert_eq!(x.min, Some(-0.5));
    assert_eq!(x.max, Some(4.0));
    assert_eq!(x.null_count, 0);
    assert!(!x.derived);
    assert!(note(&topic.notes, "receive_time_resolution").is_some());
    assert_eq!(
        note(&topic.notes, "receive_time_resolution")
            .unwrap()
            .params,
        json!({"resolution_ms": 100})
    );
    assert!(note(&topic.notes, "type_inferred").is_none());
}

fn heartbeat(name: &str, counter: i64) -> Value {
    map(vec![
        ("device_name", text(name)),
        ("restart_counter", Value::Int(counter)),
    ])
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn child_table_for_message_array() {
    let first: Vec<Value> = (0..7).map(|i| heartbeat(&format!("dev{i}"), i)).collect();
    let second: Vec<Value> = (0..6)
        .map(|i| heartbeat(&format!("dev{i}"), 10 + i))
        .collect();
    let records = [
        rec(100, map(vec![("data", Value::List(first))])),
        rec(200, map(vec![("data", Value::List(second))])),
    ];
    let entry = "rover_can_driver_devices_status";
    let out = flatten(
        entry,
        resolved("scorpio_interfaces/CbHeartbeatStatusArray"),
        &records,
    );
    let name = "rover_can_driver_devices_status__data";
    let main = table(&out, entry);
    assert_eq!(main.num_rows(), 2);
    assert_eq!(column_names(&main), ["row", "t_ns", "stamp_ns"]);
    let child = table(&out, name);
    assert_eq!(child.num_rows(), 13);
    assert_eq!(&column_names(&child)[..3], ["parent_row", "t_ns", "idx"]);
    let mut parent = vec![0u64; 7];
    parent.extend([1u64; 6]);
    assert_eq!(
        col::<UInt64Array>(&child, "parent_row").values().to_vec(),
        parent
    );
    let mut idx: Vec<u32> = (0..7).collect();
    idx.extend(0..6);
    assert_eq!(col::<UInt32Array>(&child, "idx").values().to_vec(), idx);
    let mut t_ns = vec![100i64; 7];
    t_ns.extend([200i64; 6]);
    assert_eq!(col::<Int64Array>(&child, "t_ns").values().to_vec(), t_ns);
    assert_eq!(
        child.column_by_name("device_name").unwrap().data_type(),
        &DataType::Utf8
    );
    assert_eq!(col::<StringArray>(&child, "device_name").value(8), "dev1");
    assert_eq!(col::<UInt64Array>(&child, "restart_counter").value(12), 15);

    assert_eq!(out.topic.children.len(), 1);
    let info = &out.topic.children[0];
    assert_eq!(info.table, name);
    assert_eq!(info.field, "rover_can_driver_devices_status.data[]");
    assert_eq!(info.element_key.as_deref(), Some("device_name"));
    let counter = field(
        &info.fields,
        "rover_can_driver_devices_status.data[].restart_counter",
    );
    assert_eq!(counter.column, "restart_counter");
    assert_eq!(counter.ty, ColumnType::UInt);
    assert_eq!(counter.min, Some(0.0));
    assert_eq!(counter.max, Some(15.0));
    assert!(out.topic.fields.is_empty());
    assert!(!out.topic.has_stamp);
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn primitive_lists() {
    let joint = map(vec![
        ("header", header(1, 2)),
        ("name", Value::List(vec![text("a"), text("b")])),
        ("position", Value::NumList(vec![0.5, 1.5])),
        ("velocity", Value::NumList(vec![])),
        ("effort", Value::NumList(vec![2.0])),
    ]);
    let out = flatten(
        "joint_states",
        resolved("sensor_msgs/JointState"),
        &[rec(1, joint)],
    );
    let t = table(&out, "joint_states");
    let info = &out.topic.fields;
    assert_eq!(
        field(info, "joint_states.position").ty,
        ColumnType::FloatList
    );
    assert_eq!(field(info, "joint_states.name").ty, ColumnType::TextList);
    let position = col::<ListArray>(&t, "position").value(0);
    assert_eq!(
        position
            .as_any()
            .downcast_ref::<Float64Array>()
            .unwrap()
            .values()
            .to_vec(),
        [0.5, 1.5]
    );
    let names = col::<ListArray>(&t, "name").value(0);
    let names = names.as_any().downcast_ref::<StringArray>().unwrap();
    assert_eq!((names.value(0), names.value(1)), ("a", "b"));
    assert_eq!(col::<ListArray>(&t, "velocity").value(0).len(), 0);

    let resources = map(vec![
        ("timestamp", time(5, 6)),
        ("hostname", text("jetson")),
        ("cpu_percent", Value::Bytes(vec![1, 2, 3])),
    ]);
    let resources_num = map(vec![
        ("timestamp", time(5, 6)),
        ("hostname", text("jetson")),
        ("cpu_percent", Value::NumList(vec![4.0, 300.0])),
    ]);
    let out = flatten(
        "machine_resources",
        resolved("scorpio_interfaces/MachineResources"),
        &[rec(1, resources), rec(2, resources_num)],
    );
    let t = table(&out, "machine_resources");
    assert_eq!(
        field(&out.topic.fields, "machine_resources.cpu_percent").ty,
        ColumnType::IntList
    );
    let cpu = col::<ListArray>(&t, "cpu_percent");
    let first = cpu.value(0);
    assert_eq!(
        first
            .as_any()
            .downcast_ref::<Int64Array>()
            .unwrap()
            .values()
            .to_vec(),
        [1, 2, 3]
    );
    let second = cpu.value(1);
    assert_eq!(
        second
            .as_any()
            .downcast_ref::<Int64Array>()
            .unwrap()
            .values()
            .to_vec(),
        [4, 300]
    );
    assert_eq!(
        field(&out.topic.fields, "machine_resources.cpu_percent")
            .unit
            .as_deref(),
        Some("%")
    );
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn enum_column_with_labels() {
    let (registry, _) = vendored();
    let records = [
        rec(1, map(vec![("state", Value::Int(1))])),
        rec(2, map(vec![("state", Value::Int(2))])),
    ];
    let out = flatten(
        "autonomy_manager_state",
        resolved("scorpio_interfaces/AutonomyManagerState"),
        &records,
    );
    let t = table(&out, "autonomy_manager_state");
    assert_eq!(col::<Int64Array>(&t, "state").values().to_vec(), [1, 2]);
    let f = field(&out.topic.fields, "autonomy_manager_state.state");
    assert_eq!(f.ty, ColumnType::Enum);
    assert_eq!(f.role, Some(Role::State));
    assert_eq!(
        f.enum_labels,
        registry.enum_labels("scorpio_interfaces/AutonomyManagerState", "state")
    );
    assert!(f.enum_labels.is_some());
}

#[test]
fn stamp_from_top_level_stamp() {
    let records = [rec(
        7,
        map(vec![("stamp", time(10, 500)), ("state", Value::Int(3))]),
    )];
    let out = flatten(
        "path_planner_state",
        resolved("scorpio_interfaces/AutonomyPathPlannerState"),
        &records,
    );
    let t = table(&out, "path_planner_state");
    assert_eq!(col::<Int64Array>(&t, "stamp_ns").value(0), 10_000_000_500);
    assert!(out.topic.has_stamp);
}

#[test]
fn unresolved_types_inferred() {
    let records = [
        rec(1, map(vec![("a", Value::Int(1)), ("m", Value::Int(1))])),
        rec(2, map(vec![("a", Value::Float(2.5)), ("m", text("x"))])),
    ];
    let out = flatten("odd", unresolved(), &records);
    let t = table(&out, "odd");
    assert_eq!(column_names(&t), ["row", "t_ns", "stamp_ns", "a", "m"]);
    assert_eq!(col::<Float64Array>(&t, "a").values().to_vec(), [1.0, 2.5]);
    assert_eq!(field(&out.topic.fields, "odd.a").ty, ColumnType::Float);
    assert_eq!(field(&out.topic.fields, "odd.m").ty, ColumnType::Text);
    let m = col::<StringArray>(&t, "m");
    assert_eq!((m.value(0), m.value(1)), ("1", "x"));
    assert!(note(&out.topic.notes, "type_inferred").is_some());
    assert_eq!(
        note(&out.topic.notes, "type_inferred").unwrap().params,
        json!({})
    );
    assert_eq!(out.topic.resolved_by, ResolvedBy::Unresolved);
    assert!(!out.topic.has_stamp);
}

#[test]
fn unresolved_columns_are_sorted_and_int_with_char_is_uint() {
    let records = [
        rec(1, map(vec![("z", Value::Int(0)), ("b", Value::Int(-4))])),
        rec(2, map(vec![("z", Value::Char(0x41)), ("b", Value::Int(5))])),
    ];
    let out = flatten("odd", unresolved(), &records);
    let t = table(&out, "odd");
    assert_eq!(column_names(&t), ["row", "t_ns", "stamp_ns", "b", "z"]);
    assert_eq!(field(&out.topic.fields, "odd.z").ty, ColumnType::UInt);
    assert_eq!(col::<UInt64Array>(&t, "z").values().to_vec(), [0, 65]);
    assert_eq!(field(&out.topic.fields, "odd.b").ty, ColumnType::Int);
}

#[test]
fn unresolved_message_array_and_lists() {
    let item = |n: i64| map(vec![("k", Value::Int(n))]);
    let records = [
        rec(
            1,
            map(vec![
                ("items", Value::List(vec![item(1), item(2)])),
                ("nums", Value::NumList(vec![1.5])),
                ("tags", Value::List(vec![text("a")])),
                ("raw", Value::Bytes(vec![1, 2])),
            ]),
        ),
        rec(2, map(vec![("items", Value::List(vec![item(3)]))])),
    ];
    let out = flatten("odd", unresolved(), &records);
    let child = table(&out, "odd__items");
    assert_eq!(
        col::<UInt64Array>(&child, "parent_row").values().to_vec(),
        [0, 0, 1]
    );
    assert_eq!(col::<Int64Array>(&child, "k").values().to_vec(), [1, 2, 3]);
    assert_eq!(
        field(&out.topic.fields, "odd.nums").ty,
        ColumnType::FloatList
    );
    assert_eq!(
        field(&out.topic.fields, "odd.tags").ty,
        ColumnType::TextList
    );
    assert_eq!(field(&out.topic.fields, "odd.raw").ty, ColumnType::IntList);
    assert_eq!(out.topic.children[0].field, "odd.items[]");
    assert_eq!(out.topic.children[0].fields[0].field, "odd.items[].k");
}

#[test]
fn late_path_counted_not_stored() {
    let mut records: Vec<RawRecord> = (0..300)
        .map(|i| rec(i, map(vec![("a", Value::Int(i))])))
        .collect();
    records[299].value = map(vec![("a", Value::Int(299)), ("b", Value::Int(1))]);
    let out = flatten("odd", unresolved(), &records);
    let t = table(&out, "odd");
    assert_eq!(t.num_rows(), 300);
    assert!(t.column_by_name("b").is_none());
    let n = note(&out.topic.notes, "late_field_not_stored").unwrap();
    assert_eq!(
        n.params,
        json!({"path": "b", "count": 1, "infer_rows": 256})
    );
    assert_eq!(Flattener::INFER_ROWS, 256);
}

#[test]
fn path_within_the_first_rows_is_stored() {
    let mut records: Vec<RawRecord> = (0..300)
        .map(|i| rec(i, map(vec![("a", Value::Int(i))])))
        .collect();
    records[255].value = map(vec![("a", Value::Int(255)), ("b", Value::Int(1))]);
    let out = flatten("odd", unresolved(), &records);
    let t = table(&out, "odd");
    assert_eq!(t.column_by_name("b").unwrap().null_count(), 299);
    assert!(note(&out.topic.notes, "late_field_not_stored").is_none());
}

#[test]
fn missing_fields_are_null() {
    let records = [
        rec(1, map(vec![("data", Value::Float(1.0))])),
        rec(2, map(vec![])),
        rec(3, map(vec![("data", Value::Null)])),
    ];
    let out = flatten("vesc1_current", resolved("std_msgs/Float32"), &records);
    let t = table(&out, "vesc1_current");
    let data = col::<Float64Array>(&t, "data");
    assert_eq!(
        (data.is_null(0), data.is_null(1), data.is_null(2)),
        (false, true, true)
    );
    assert!(col::<Int64Array>(&t, "stamp_ns").is_null(0));
    let f = field(&out.topic.fields, "vesc1_current.data");
    assert_eq!(f.null_count, 2);
    assert_eq!(f.unit.as_deref(), Some("A"));
    assert!(note(&out.topic.notes, "value_did_not_fit").is_none());
}

#[test]
fn root_text_row_is_null_and_noted() {
    let records = [
        rec(1, map(vec![("data", Value::Float(1.0))])),
        rec(2, text("failed to deserialize")),
    ];
    let out = flatten("vesc1_current", resolved("std_msgs/Float32"), &records);
    let t = table(&out, "vesc1_current");
    assert_eq!(t.num_rows(), 2);
    assert!(col::<Float64Array>(&t, "data").is_null(1));
    assert_eq!(col::<Int64Array>(&t, "t_ns").value(1), 2);
    assert_eq!(
        note(&out.topic.notes, "recorder_deserialization_failed")
            .unwrap()
            .params,
        json!({"count": 1})
    );
}

#[test]
fn value_that_does_not_fit_is_null_and_counted() {
    let records = [
        rec(1, map(vec![("data", Value::Float(1.0))])),
        rec(2, map(vec![("data", text("oops"))])),
        rec(3, map(vec![("data", map(vec![("x", Value::Int(1))]))])),
    ];
    let out = flatten("vesc1_current", resolved("std_msgs/Float32"), &records);
    let t = table(&out, "vesc1_current");
    let data = col::<Float64Array>(&t, "data");
    assert_eq!((data.is_null(1), data.is_null(2)), (true, true));
    assert_eq!(
        note(&out.topic.notes, "value_did_not_fit").unwrap().params,
        json!({"count": 2})
    );
}

#[test]
fn field_set_resolution_is_noted() {
    let res = Resolution {
        full_type: Some("std_msgs/Float32".to_string()),
        how: ResolvedBy::FieldSet,
    };
    let out = flatten(
        "vesc1_current",
        res,
        &[rec(1, map(vec![("data", Value::Float(1.0))]))],
    );
    assert_eq!(
        note(&out.topic.notes, "type_by_field_set").unwrap().params,
        json!({"full_type": "std_msgs/Float32"})
    );
}

#[test]
fn uint64_beyond_i64() {
    let registry = custom_registry(&[("rde_test_msgs/Big", "uint64 big\nint64 small\n")]);
    let records = [
        rec(
            1,
            map(vec![
                ("big", Value::UInt(u64::MAX)),
                ("small", Value::Int(-1)),
            ]),
        ),
        rec(
            2,
            map(vec![
                ("big", Value::Int(7)),
                ("small", Value::UInt(u64::MAX)),
            ]),
        ),
    ];
    let out = flatten_with(&registry, "big", resolved("rde_test_msgs/Big"), &records);
    let t = table(&out, "big");
    let big = col::<UInt64Array>(&t, "big");
    assert_eq!((big.value(0), big.value(1)), (u64::MAX, 7));
    let small = col::<Int64Array>(&t, "small");
    assert_eq!(small.value(0), -1);
    assert!(small.is_null(1));
    assert_eq!(
        note(&out.topic.notes, "value_did_not_fit").unwrap().params,
        json!({"count": 1})
    );
    assert_eq!(
        field(&out.topic.fields, "big.big").max,
        Some(u64::MAX as f64)
    );
}

#[test]
fn char_zero_and_hex_in_one_column() {
    let registry = custom_registry(&[("rde_test_msgs/C", "char c\nbool flag\n")]);
    let records = [
        rec(
            1,
            map(vec![("c", Value::Int(0)), ("flag", Value::Bool(true))]),
        ),
        rec(
            2,
            map(vec![("c", Value::Char(0x41)), ("flag", Value::Bool(false))]),
        ),
    ];
    let out = flatten_with(&registry, "c", resolved("rde_test_msgs/C"), &records);
    let t = table(&out, "c");
    assert_eq!(col::<UInt64Array>(&t, "c").values().to_vec(), [0, 65]);
    assert_eq!(field(&out.topic.fields, "c.c").ty, ColumnType::UInt);
    let flag = col::<BooleanArray>(&t, "flag");
    assert_eq!((flag.value(0), flag.value(1)), (true, false));
    assert_eq!(field(&out.topic.fields, "c.flag").ty, ColumnType::Bool);
    assert_eq!(field(&out.topic.fields, "c.flag").min, None);
}

#[test]
fn nan_and_inf_stored() {
    let records = [
        rec(1, map(vec![("data", Value::Float(f64::NAN))])),
        rec(2, map(vec![("data", Value::Float(f64::INFINITY))])),
        rec(3, map(vec![("data", Value::Float(-2.0))])),
        rec(4, map(vec![("data", Value::Float(f64::NEG_INFINITY))])),
        rec(5, map(vec![("data", Value::Float(5.0))])),
    ];
    let out = flatten("vesc1_current", resolved("std_msgs/Float32"), &records);
    let t = table(&out, "vesc1_current");
    let data = col::<Float64Array>(&t, "data");
    assert!(data.value(0).is_nan());
    assert_eq!(data.value(1), f64::INFINITY);
    assert_eq!(data.value(3), f64::NEG_INFINITY);
    // Statistics ignore every non finite value.
    let f = field(&out.topic.fields, "vesc1_current.data");
    assert_eq!(f.min, Some(-2.0));
    assert_eq!(f.max, Some(5.0));
    assert_eq!(f.null_count, 0);
}

#[test]
fn only_non_finite_gives_no_min_max() {
    let out = flatten(
        "vesc1_current",
        resolved("std_msgs/Float32"),
        &[
            rec(1, map(vec![("data", Value::Float(f64::INFINITY))])),
            rec(2, map(vec![("data", Value::Float(f64::NEG_INFINITY))])),
        ],
    );
    let f = field(&out.topic.fields, "vesc1_current.data");
    assert_eq!((f.min, f.max), (None, None));
}

#[test]
fn nan_only_gives_no_min_max() {
    let out = flatten(
        "vesc1_current",
        resolved("std_msgs/Float32"),
        &[rec(1, map(vec![("data", Value::Float(f64::NAN))]))],
    );
    let f = field(&out.topic.fields, "vesc1_current.data");
    assert_eq!((f.min, f.max), (None, None));
}

#[test]
fn grandchild_table() {
    let registry = custom_registry(&[
        ("rde_test_msgs/Leaf", "int32 v\n"),
        ("rde_test_msgs/Inner", "string name\nLeaf[] b\n"),
        ("rde_test_msgs/Outer", "Inner[] a\n"),
    ]);
    let leaf = |v: i64| map(vec![("v", Value::Int(v))]);
    let inner = |name: &str, leaves: Vec<Value>| {
        map(vec![("name", text(name)), ("b", Value::List(leaves))])
    };
    let records = [
        rec(
            10,
            map(vec![(
                "a",
                Value::List(vec![
                    inner("p", vec![leaf(1), leaf(2)]),
                    inner("q", vec![]),
                    inner("r", vec![leaf(3)]),
                ]),
            )]),
        ),
        rec(
            20,
            map(vec![("a", Value::List(vec![inner("s", vec![leaf(4)])]))]),
        ),
    ];
    let out = flatten_with(&registry, "o", resolved("rde_test_msgs/Outer"), &records);
    let a = table(&out, "o__a");
    assert_eq!(column_names(&a), ["parent_row", "t_ns", "idx", "name"]);
    assert_eq!(a.num_rows(), 4);
    let b = table(&out, "o__a__b");
    assert_eq!(
        column_names(&b),
        ["parent_row", "t_ns", "idx", "parent_idx", "v"]
    );
    assert_eq!(
        col::<UInt64Array>(&b, "parent_row").values().to_vec(),
        [0, 0, 0, 1]
    );
    assert_eq!(
        col::<Int64Array>(&b, "t_ns").values().to_vec(),
        [10, 10, 10, 20]
    );
    assert_eq!(
        col::<UInt32Array>(&b, "idx").values().to_vec(),
        [0, 1, 0, 0]
    );
    assert_eq!(
        col::<UInt32Array>(&b, "parent_idx").values().to_vec(),
        [0, 0, 2, 0]
    );
    assert_eq!(col::<Int64Array>(&b, "v").values().to_vec(), [1, 2, 3, 4]);
    let children: Vec<&str> = out
        .topic
        .children
        .iter()
        .map(|c| c.table.as_str())
        .collect();
    assert_eq!(children, ["o__a", "o__a__b"]);
    assert_eq!(out.topic.children[1].field, "o.a[].b[]");
    assert_eq!(out.topic.children[1].fields[0].field, "o.a[].b[].v");
}

#[test]
fn voxel_mode_replaces_payload_column() {
    let update = |session: i64, sequence: i64, kind: i64, offset: u64, len: u64| {
        map(vec![
            ("header", header(3, 4)),
            ("session", Value::Int(session)),
            ("sequence", Value::Int(sequence)),
            ("kind", Value::Int(kind)),
            ("compression", Value::Int(0)),
            ("resolution", Value::Float(0.02)),
            ("data_offset", Value::UInt(offset)),
            ("data_len", Value::UInt(len)),
        ])
    };
    let records = [
        rec(1, update(9, 0, 1, 0, 10)),
        rec(2, update(9, 1, 0, 10, 0)),
    ];
    let out = flatten(
        "voxels_recording",
        resolved("r3v_interfaces/VoxelMapUpdate"),
        &records,
    );
    let t = table(&out, "voxels_recording");
    let names = column_names(&t);
    for wanted in [
        "session",
        "sequence",
        "kind",
        "compression",
        "resolution",
        "data_offset",
        "data_len",
    ] {
        assert!(names.iter().any(|n| n == wanted), "missing {wanted}");
    }
    assert!(!names.iter().any(|n| n == "data"));
    assert_eq!(&names[names.len() - 2..], ["data_offset", "data_len"]);
    assert_eq!(
        col::<UInt64Array>(&t, "data_len").values().to_vec(),
        [10, 0]
    );
    assert_eq!(
        col::<UInt64Array>(&t, "data_offset").values().to_vec(),
        [0, 10]
    );
    let len = field(&out.topic.fields, "voxels_recording.data_len");
    assert_eq!(len.label.as_deref(), Some("data size"));
    assert_eq!(len.unit.as_deref(), Some("B"));
    assert_eq!(len.ty, ColumnType::UInt);
    // The stand-in of the payload carries the role, so readers of schema.json find the stream.
    assert_eq!(len.role, Some(Role::VoxelStream));
    assert!(out.topic.fields.iter().all(|f| {
        f.field != "voxels_recording.data_offset" && f.field != "voxels_recording.data"
    }));
    assert_eq!(
        field(&out.topic.fields, "voxels_recording.kind").ty,
        ColumnType::Enum
    );
    assert_eq!(
        field(&out.topic.fields, "voxels_recording.resolution")
            .unit
            .as_deref(),
        Some("m")
    );
}

#[test]
fn voxel_mode_missing_offsets_are_null() {
    let out = flatten(
        "voxels_recording",
        resolved("r3v_interfaces/VoxelMapUpdate"),
        &[rec(1, map(vec![("session", Value::Int(1))]))],
    );
    let t = table(&out, "voxels_recording");
    assert!(col::<UInt64Array>(&t, "data_len").is_null(0));
    assert!(col::<UInt64Array>(&t, "data_offset").is_null(0));
}

#[test]
fn drain_then_finish_keeps_row_numbers() {
    let (registry, semantics) = vendored();
    let mut f = Flattener::new(
        "vesc1_current",
        resolved("std_msgs/Float32"),
        registry,
        semantics,
    );
    let record = |i: i64| rec(i, map(vec![("data", Value::Float(i as f64))]));
    for i in 0..5_000 {
        f.push(&record(i));
    }
    let before = f.buffered_bytes();
    assert!(before > 0);
    let drained = f.drain();
    assert!(f.buffered_bytes() < before);
    assert!(f.drain().is_empty());
    for i in 5_000..10_000 {
        f.push(&record(i));
    }
    let out = f.finish();

    let first = FlattenOutput {
        tables: drained,
        topic: out.topic.clone(),
    };
    let a = table(&first, "vesc1_current");
    let b = table(&out, "vesc1_current");
    assert_eq!(a.num_rows(), 5_000);
    assert_eq!(b.num_rows(), 5_000);
    let rows_a = col::<UInt64Array>(&a, "row");
    let rows_b = col::<UInt64Array>(&b, "row");
    assert_eq!((rows_a.value(0), rows_a.value(4_999)), (0, 4_999));
    assert_eq!((rows_b.value(0), rows_b.value(4_999)), (5_000, 9_999));
    assert_eq!(out.topic.count, 10_000);
    assert_eq!(
        field(&out.topic.fields, "vesc1_current.data").max,
        Some(9_999.0)
    );
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn finish_emits_empty_tables_when_nothing_was_pushed() {
    let out = flatten("odd", unresolved(), &[]);
    assert_eq!(table(&out, "odd").num_rows(), 0);
    assert_eq!(out.topic.count, 0);
    assert_eq!(out.topic.first_ns, None);
    let out = flatten(
        "rover_can_driver_devices_status",
        resolved("scorpio_interfaces/CbHeartbeatStatusArray"),
        &[],
    );
    assert_eq!(
        table(&out, "rover_can_driver_devices_status__data").num_rows(),
        0
    );
}

#[test]
fn unresolved_drain_waits_for_the_schema() {
    let (registry, semantics) = vendored();
    let mut f = Flattener::new("odd", unresolved(), registry, semantics);
    for i in 0..10 {
        f.push(&rec(i, map(vec![("a", Value::Int(i))])));
    }
    assert!(f.drain().is_empty());
    assert!(f.buffered_bytes() > 0);
    for i in 10..300 {
        f.push(&rec(i, map(vec![("a", Value::Int(i))])));
    }
    let drained = f.drain();
    assert_eq!(drained.len(), 1);
    assert_eq!(drained[0].1.num_rows(), 300);
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn child_columns_find_the_type_rules_of_their_element() {
    // CbHeartbeatStatus has `restart_counter` (role counter) and `time_from_last_heartbeat`
    // (unit s) as rules of its own type, found through the array of another type.
    let entry = "rover_can_driver_devices_status";
    let element = map(vec![
        ("device_name", text("a")),
        ("restart_counter", Value::Int(1)),
        ("time_from_last_heartbeat", Value::Float(0.5)),
    ]);
    let out = flatten(
        entry,
        resolved("scorpio_interfaces/CbHeartbeatStatusArray"),
        &[rec(1, map(vec![("data", Value::List(vec![element]))]))],
    );
    let fields = &out.topic.children[0].fields;
    let counter = field(fields, &format!("{entry}.data[].restart_counter"));
    assert_eq!(counter.role, Some(Role::Counter));
    let time = field(fields, &format!("{entry}.data[].time_from_last_heartbeat"));
    assert_eq!(time.unit.as_deref(), Some("s"));
}

fn temp_semantics(yaml: &str) -> (tempfile::TempDir, Semantics) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("rules.yaml"), yaml).unwrap();
    let semantics = Semantics::load(dir.path()).unwrap();
    (dir, semantics)
}

#[test]
fn element_type_rule_precedence() {
    let registry = custom_registry(&[
        ("rde_test_msgs/Leaf", "int32 v\nint32 w\n"),
        ("rde_test_msgs/Inner", "int32 v\nint32 w\nLeaf[] b\n"),
        ("rde_test_msgs/Outer", "Inner[] a\n"),
    ]);
    let yaml = r#"
types:
  rde_test_msgs/Leaf:
    fields:
      v: { unit: leaf_unit, label: leaf_label, role: counter }
      w: { unit: leaf_unit_w }
  rde_test_msgs/Inner:
    fields:
      v: { unit: inner_unit, label: inner_label, role: counter }
      w: { unit: inner_unit_w, label: inner_label_w }
  rde_test_msgs/Outer:
    fields:
      "a[].v": { unit: outer_unit, label: outer_label, role: state }
      "a[].w": { unit: outer_unit_w, label: outer_label_w, role: state }
      "a[].b[].v": { unit: outer_unit_b, label: outer_label_b }
entries:
  ent:
    fields:
      "a[].v": { unit: entry_unit }
"#;
    let (_dir, semantics) = temp_semantics(yaml);
    let mut f = Flattener::new(
        "ent",
        resolved("rde_test_msgs/Outer"),
        &registry,
        &semantics,
    );
    let leaf = map(vec![("v", Value::Int(1)), ("w", Value::Int(2))]);
    let inner = map(vec![
        ("v", Value::Int(1)),
        ("w", Value::Int(2)),
        ("b", Value::List(vec![leaf])),
    ]);
    f.push(&rec(1, map(vec![("a", Value::List(vec![inner]))])));
    let out = f.finish();

    let a = &out.topic.children[0].fields;
    let v = field(a, "ent.a[].v");
    // entry rule > element type rule > outer type rule, per attribute
    assert_eq!(v.unit.as_deref(), Some("entry_unit"));
    assert_eq!(v.label.as_deref(), Some("inner_label"));
    assert_eq!(v.role, Some(Role::Counter));
    let w = field(a, "ent.a[].w");
    assert_eq!(w.unit.as_deref(), Some("inner_unit_w"));
    assert_eq!(w.label.as_deref(), Some("inner_label_w"));

    // a grandchild uses its own element type, then the outer type by full path
    let b = &out.topic.children[1].fields;
    let v = field(b, "ent.a[].b[].v");
    assert_eq!(v.unit.as_deref(), Some("leaf_unit"));
    assert_eq!(v.label.as_deref(), Some("leaf_label"));
    assert_eq!(v.role, Some(Role::Counter));
    let w = field(b, "ent.a[].b[].w");
    assert_eq!(w.unit.as_deref(), Some("leaf_unit_w"));
    assert_eq!(w.label, None);
}

#[test]
fn outer_type_rule_applies_when_the_element_has_none() {
    let registry = custom_registry(&[
        ("rde_test_msgs/Inner", "int32 v\n"),
        ("rde_test_msgs/Outer", "Inner[] a\n"),
    ]);
    let yaml = r#"
types:
  rde_test_msgs/Outer:
    fields:
      "a[].v": { unit: outer_unit, role: state }
"#;
    let (_dir, semantics) = temp_semantics(yaml);
    let mut f = Flattener::new(
        "ent",
        resolved("rde_test_msgs/Outer"),
        &registry,
        &semantics,
    );
    f.push(&rec(
        1,
        map(vec![(
            "a",
            Value::List(vec![map(vec![("v", Value::Int(1))])]),
        )]),
    ));
    let out = f.finish();
    let v = field(&out.topic.children[0].fields, "ent.a[].v");
    assert_eq!(v.unit.as_deref(), Some("outer_unit"));
    assert_eq!(v.role, Some(Role::State));
}

#[test]
fn third_level_message_array_is_noted_for_resolved_types() {
    let registry = custom_registry(&[
        ("rde_test_msgs/L3", "int32 v\n"),
        ("rde_test_msgs/L2", "L3[] c\n"),
        ("rde_test_msgs/L1", "L2[] b\n"),
        ("rde_test_msgs/Outer", "L1[] a\n"),
    ]);
    let l3 = |v: i64| map(vec![("v", Value::Int(v))]);
    let l2 = map(vec![("c", Value::List(vec![l3(1), l3(2)]))]);
    let l1 = map(vec![("b", Value::List(vec![l2]))]);
    let no_c = map(vec![("c", Value::List(vec![]))]);
    let l1_empty = map(vec![("b", Value::List(vec![no_c]))]);
    let records = [
        rec(1, map(vec![("a", Value::List(vec![l1.clone()]))])),
        rec(2, map(vec![("a", Value::List(vec![l1]))])),
        rec(3, map(vec![("a", Value::List(vec![l1_empty]))])),
    ];
    let out = flatten_with(&registry, "o", resolved("rde_test_msgs/Outer"), &records);
    let tables: Vec<&str> = out.tables.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(tables, ["o", "o__a", "o__a__b"]);
    // two records had elements below the second level, the empty list does not count
    let n = note(&out.topic.notes, "late_field_not_stored").unwrap();
    assert_eq!(
        n.params,
        json!({"path": "a[].b[].c[].v", "count": 2, "infer_rows": 256})
    );
    assert_eq!(
        out.topic
            .notes
            .iter()
            .filter(|n| n.code == "late_field_not_stored")
            .count(),
        1
    );
}

#[test]
fn unresolved_message_array_empty_in_some_records_has_no_list_column() {
    let item = |n: i64| map(vec![("k", Value::Int(n))]);
    let records = [
        rec(1, map(vec![("items", Value::List(vec![]))])),
        rec(2, map(vec![("items", Value::List(vec![item(1), item(2)]))])),
        rec(3, map(vec![("items", Value::NumList(vec![]))])),
    ];
    let out = flatten("odd", unresolved(), &records);
    let t = table(&out, "odd");
    assert_eq!(column_names(&t), ["row", "t_ns", "stamp_ns"]);
    assert!(out.topic.fields.is_empty());
    let child = table(&out, "odd__items");
    assert_eq!(
        col::<UInt64Array>(&child, "parent_row").values().to_vec(),
        [1, 1]
    );
    assert_eq!(out.topic.children[0].field, "odd.items[]");
    assert!(note(&out.topic.notes, "value_did_not_fit").is_none());
}

/// Fields a record has and the resolved type lacks are dropped and named in one note (I2).
#[test]
fn fields_the_resolved_type_lacks_are_noted() {
    let with_extras = |x: f64| {
        let Value::Map(mut fields) = pose_stamped(x) else {
            unreachable!()
        };
        fields.push(("covariance_hint".to_string(), Value::Int(42)));
        for (name, value) in &mut fields {
            if name == "pose"
                && let Value::Map(pose) = value
                && let Some((_, Value::Map(position))) =
                    pose.iter_mut().find(|(n, _)| n == "position")
            {
                position.push(("extra_w".to_string(), Value::Float(7.0)));
            }
        }
        Value::Map(fields)
    };
    let records = [
        rec(1, with_extras(1.0)),
        rec(2, pose_stamped(2.0)),
        rec(3, with_extras(3.0)),
    ];
    let out = flatten(
        "robot_pose",
        resolved("geometry_msgs/PoseStamped"),
        &records,
    );
    let t = table(&out, "robot_pose");
    assert_eq!(t.num_rows(), 3);
    let names = column_names(&t);
    assert!(
        !names
            .iter()
            .any(|n| n == "covariance_hint" || n.ends_with("extra_w"))
    );
    let n = note(&out.topic.notes, "extra_fields").unwrap();
    assert_eq!(
        n.params,
        json!({
            "paths": ["covariance_hint", "pose.position.extra_w"],
            "path_count": 2,
            "count": 2
        })
    );
    // Without extras there is no note.
    let out = flatten(
        "robot_pose",
        resolved("geometry_msgs/PoseStamped"),
        &[rec(1, pose_stamped(1.0))],
    );
    assert!(note(&out.topic.notes, "extra_fields").is_none());
}

/// The note lists at most 20 paths (sorted) and counts them all.
#[test]
fn extra_fields_note_is_bounded() {
    let Value::Map(mut fields) = pose_stamped(1.0) else {
        unreachable!()
    };
    for i in 0..25 {
        fields.push((format!("extra_{i:02}"), Value::Int(i)));
    }
    let out = flatten(
        "robot_pose",
        resolved("geometry_msgs/PoseStamped"),
        &[rec(1, Value::Map(fields))],
    );
    let n = note(&out.topic.notes, "extra_fields").unwrap();
    let want: Vec<String> = (0..20).map(|i| format!("extra_{i:02}")).collect();
    assert_eq!(
        n.params,
        json!({ "paths": want, "path_count": 25, "count": 1 })
    );
}

/// An element of a message array with a field its type lacks is named with its `[]` path.
#[test]
fn extra_fields_in_child_elements_are_noted() {
    let registry = custom_registry(&[
        ("rde_test_msgs/Item", "int32 v\n"),
        ("rde_test_msgs/Outer", "Item[] a\n"),
    ]);
    let item = map(vec![("v", Value::Int(1)), ("w", Value::Int(2))]);
    let records = [rec(1, map(vec![("a", Value::List(vec![item]))]))];
    let out = flatten_with(&registry, "o", resolved("rde_test_msgs/Outer"), &records);
    let n = note(&out.topic.notes, "extra_fields").unwrap();
    assert_eq!(
        n.params,
        json!({ "paths": ["a[].w"], "path_count": 1, "count": 1 })
    );
}

/// The recorder's placeholder member of a message without fields is no column and no extra
/// field, at the top level and nested (m12).
#[test]
fn empty_message_placeholder_is_dropped() {
    let placeholder = || {
        map(vec![(
            "structure_needs_at_least_one_member",
            Value::UInt(0),
        )])
    };
    let out = flatten(
        "empty_message",
        resolved("std_msgs/Empty"),
        &[rec(1, placeholder()), rec(2, placeholder())],
    );
    assert!(out.topic.fields.is_empty(), "{:?}", out.topic.fields);
    assert!(note(&out.topic.notes, "extra_fields").is_none());
    assert!(note(&out.topic.notes, "value_did_not_fit").is_none());
    assert_eq!(table(&out, "empty_message").num_rows(), 2);

    let registry = custom_registry(&[
        ("rde_test_msgs/Nothing", ""),
        ("rde_test_msgs/Holder", "int32 a\nNothing n\n"),
    ]);
    let records = [rec(
        1,
        map(vec![("a", Value::Int(1)), ("n", placeholder())]),
    )];
    let out = flatten_with(&registry, "h", resolved("rde_test_msgs/Holder"), &records);
    let names = column_names(&table(&out, "h"));
    assert!(
        !names.iter().any(|n| n.contains("structure_needs")),
        "{names:?}"
    );
    assert!(note(&out.topic.notes, "extra_fields").is_none());
    assert!(note(&out.topic.notes, "value_did_not_fit").is_none());
}

#[test]
fn a_child_table_knows_its_position_and_element_key() {
    let registry = custom_registry(&[
        (
            "t/Outer",
            "int32 a\nt/Elem[] list\nt/Box box\nint32 z\nt/Elem[] last",
        ),
        ("t/Box", "t/Elem[] inner\nint32 n"),
        ("t/Elem", "float64 v\nt/Leaf[] leaves\nint32 id"),
        ("t/Leaf", "float64 w"),
    ]);
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("t.yaml"),
        "# t\ntypes:\n  t/Elem: { element_key: id }\n  t/Leaf: { element_key: w }\n",
    )
    .unwrap();
    let semantics = Semantics::load(dir.path()).unwrap();
    let out = Flattener::new("o", resolved("t/Outer"), &registry, &semantics).finish();
    let got: Vec<(&str, u32, Option<&str>)> = out
        .topic
        .children
        .iter()
        .map(|c| (c.field.as_str(), c.position, c.element_key.as_deref()))
        .collect();
    // A key that is no text or integer field (t/Leaf.w) names no element.
    assert_eq!(
        got,
        [
            ("o.list[]", 1, Some("id")),
            ("o.list[].leaves[]", 1, None),
            ("o.box.inner[]", 0, Some("id")),
            ("o.box.inner[].leaves[]", 1, None),
            ("o.last[]", 4, Some("id")),
            ("o.last[].leaves[]", 1, None),
        ]
    );
}

#[test]
fn an_inferred_child_table_has_its_place_among_the_sorted_fields() {
    let (registry, semantics) = vendored();
    let mut f = Flattener::new("odd", unresolved(), registry, semantics);
    f.push(&rec(
        1,
        map(vec![
            ("z", Value::Int(1)),
            ("items", Value::List(vec![map(vec![("k", Value::Int(1))])])),
            ("a", Value::Int(2)),
        ]),
    ));
    let child = &f.finish().topic.children[0];
    assert_eq!((child.position, child.element_key.as_deref()), (1, None));
}

/// An `element_key` that names no field or type is ignored at run time, so it is caught here.
#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn every_shipped_element_key_is_a_field_that_can_name_an_element() {
    let dir = repo_root().join("schemas/semantics");
    let (registry, semantics) = vendored();
    let mut seen = 0;
    for file in std::fs::read_dir(dir).unwrap() {
        let path = file.unwrap().path();
        let text = std::fs::read_to_string(&path).unwrap();
        seen += text.matches("element_key:").count();
    }
    let mut checked = 0;
    for ty in registry.types() {
        let Some(key) = semantics.element_key(&ty.full_name) else {
            continue;
        };
        checked += 1;
        let mut types: Vec<_> = registry.types().cloned().collect();
        let list = format!("{}[] data", ty.full_name);
        types.push(parse_msg("t/List", &list, "test.msg").unwrap());
        let outer = Registry::from_types(types).unwrap();
        let out = Flattener::new("o", resolved("t/List"), &outer, semantics).finish();
        assert_eq!(
            out.topic.children[0].element_key.as_deref(),
            Some(key),
            "{}",
            ty.full_name
        );
    }
    assert!(seen > 0);
    assert_eq!(
        checked, seen,
        "an element_key of a type that does not exist"
    );
}
