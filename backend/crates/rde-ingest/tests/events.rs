//! Event rows: state bands, counter steps, silent gaps, and the `events.parquet` file.

use std::fs::File;
use std::sync::Arc;

use arrow::array::{
    Array, ArrayRef, BooleanArray, Int64Array, RecordBatch, StringArray, UInt64Array,
};
use arrow::datatypes::{DataType, Field, Schema};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_ingest::{EventExtractor, EventKind, EventRow, gap_rows, timing_note, write_events};
use rde_model::{ColumnType, FieldInfo, TimingClass, TopicTiming};
use rde_schema::Role;

const S: i64 = 1_000_000_000;

fn field(
    name: &str,
    ty: ColumnType,
    role: Option<Role>,
    labels: Option<Vec<(i64, String)>>,
) -> FieldInfo {
    FieldInfo {
        field: format!("entry.{name}"),
        column: name.to_string(),
        ty,
        unit: None,
        label: None,
        enum_labels: labels,
        role,
        derived: false,
        min: None,
        max: None,
        null_count: 0,
    }
}

fn batch(times: &[i64], column: &str, values: ArrayRef) -> RecordBatch {
    let schema = Schema::new(vec![
        Field::new("t_ns", DataType::Int64, false),
        Field::new(column, values.data_type().clone(), true),
    ]);
    RecordBatch::try_new(
        Arc::new(schema),
        vec![Arc::new(Int64Array::from(times.to_vec())), values],
    )
    .unwrap()
}

fn row(r: &EventRow) -> (i64, i64, &str, Option<i64>) {
    (r.t0_ns, r.t1_ns, r.label.as_str(), r.value)
}

fn state_labels() -> Vec<(i64, String)> {
    vec![
        (0, "IDLE".into()),
        (1, "EXECUTE".into()),
        (3, "RESUME".into()),
    ]
}

#[test]
fn state_bands_from_enum() {
    let f = field(
        "state",
        ColumnType::Enum,
        Some(Role::State),
        Some(state_labels()),
    );
    let mut ex = EventExtractor::new("autonomy_manager_state", &[f]);
    let times: Vec<i64> = (0..5).map(|i| i * S).collect();
    ex.consume(&batch(
        &times,
        "state",
        Arc::new(Int64Array::from(vec![0, 0, 1, 1, 3])),
    ));
    let rows = ex.finish(10 * S);
    assert_eq!(rows.len(), 3);
    assert_eq!(row(&rows[0]), (0, 2 * S, "IDLE", Some(0)));
    assert_eq!(row(&rows[1]), (2 * S, 4 * S, "EXECUTE", Some(1)));
    assert_eq!(row(&rows[2]), (4 * S, 10 * S, "RESUME", Some(3)));
    for r in &rows {
        assert_eq!(r.entry, "autonomy_manager_state");
        assert_eq!(r.kind, EventKind::State);
        assert_eq!(r.field.as_deref(), Some("entry.state"));
    }
}

#[test]
fn state_runs_continue_across_batches() {
    let f = field("state", ColumnType::Enum, None, Some(state_labels()));
    let mut ex = EventExtractor::new("e", &[f]);
    ex.consume(&batch(
        &[0, S],
        "state",
        Arc::new(Int64Array::from(vec![0, 0])),
    ));
    ex.consume(&batch(
        &[2 * S, 3 * S],
        "state",
        Arc::new(Int64Array::from(vec![0, 1])),
    ));
    let rows = ex.finish(5 * S);
    assert_eq!(rows.len(), 2);
    assert_eq!(row(&rows[0]), (0, 3 * S, "IDLE", Some(0)));
    assert_eq!(row(&rows[1]), (3 * S, 5 * S, "EXECUTE", Some(1)));
}

#[test]
fn state_without_label_uses_the_number() {
    let f = field("mode", ColumnType::Enum, None, Some(state_labels()));
    let mut ex = EventExtractor::new("e", &[f]);
    ex.consume(&batch(
        &[0, S],
        "mode",
        Arc::new(Int64Array::from(vec![1, 9])),
    ));
    let rows = ex.finish(2 * S);
    assert_eq!(row(&rows[1]), (S, 2 * S, "9", Some(9)));
}

#[test]
fn bool_bands() {
    let f = field("flag", ColumnType::Bool, None, None);
    let mut ex = EventExtractor::new("e", &[f]);
    let values = BooleanArray::from(vec![true, true, false]);
    ex.consume(&batch(&[0, S, 2 * S], "flag", Arc::new(values)));
    let rows = ex.finish(3 * S);
    assert_eq!(rows.len(), 2);
    assert_eq!(row(&rows[0]), (0, 2 * S, "true", Some(1)));
    assert_eq!(row(&rows[1]), (2 * S, 3 * S, "false", Some(0)));
}

#[test]
fn counter_increments_and_reset() {
    let f = field("errors", ColumnType::UInt, Some(Role::Counter), None);
    let mut ex = EventExtractor::new("e", &[f]);
    let values = UInt64Array::from(vec![1132, 1133, 1135, 0]);
    ex.consume(&batch(&[0, S, 2 * S, 3 * S], "errors", Arc::new(values)));
    let rows = ex.finish(10 * S);
    assert_eq!(rows.len(), 3);
    assert_eq!(row(&rows[0]), (S, S, "+1", Some(1133)));
    assert_eq!(row(&rows[1]), (2 * S, 2 * S, "+2", Some(1135)));
    assert_eq!(row(&rows[2]), (3 * S, 3 * S, "reset", Some(0)));
    assert!(rows.iter().all(|r| r.kind == EventKind::Counter));
}

#[test]
fn counter_unchanged_gives_no_row_and_baseline_spans_batches() {
    let f = field("n", ColumnType::Int, Some(Role::Counter), None);
    let mut ex = EventExtractor::new("e", &[f]);
    ex.consume(&batch(&[0, S], "n", Arc::new(Int64Array::from(vec![5, 5]))));
    ex.consume(&batch(&[2 * S], "n", Arc::new(Int64Array::from(vec![6]))));
    let rows = ex.finish(10 * S);
    assert_eq!(rows.len(), 1);
    assert_eq!(row(&rows[0]), (2 * S, 2 * S, "+1", Some(6)));
}

#[test]
fn other_fields_give_no_events() {
    let f = field("speed", ColumnType::Float, None, None);
    let mut ex = EventExtractor::new("e", &[f]);
    ex.consume(&batch(&[0], "speed", Arc::new(Int64Array::from(vec![1]))));
    assert!(ex.finish(S).is_empty());
}

#[test]
fn gap_rows_shape() {
    let rows = gap_rows("robot_pose", &[(1, 2)]);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].entry, "robot_pose");
    assert_eq!(rows[0].kind, EventKind::Gap);
    assert_eq!(rows[0].field, None);
    assert_eq!((rows[0].t0_ns, rows[0].t1_ns), (1, 2));
    assert_eq!(rows[0].label, "silent");
    assert_eq!(rows[0].value, None);
}

#[test]
fn timing_notes() {
    let periodic = TopicTiming {
        class: TimingClass::Periodic {
            median_interval_s: 1.0,
        },
        hold_s: 2.5,
        decided_by: "data".into(),
    };
    let note = timing_note(&periodic);
    assert_eq!(note.code, "timing_periodic");
    assert_eq!(
        note.params,
        serde_json::json!({"median_interval_s": 1.0, "hold_s": 2.5, "decided_by": "data"})
    );

    let on_change = TopicTiming {
        class: TimingClass::OnChange,
        hold_s: 12.0,
        decided_by: "semantics".into(),
    };
    let note = timing_note(&on_change);
    assert_eq!(note.code, "timing_on_change");
    assert_eq!(note.params, serde_json::json!({"decided_by": "semantics"}));
}

fn event(
    entry: &str,
    kind: EventKind,
    field: Option<&str>,
    t0: i64,
    value: Option<i64>,
) -> EventRow {
    EventRow {
        entry: entry.into(),
        kind,
        field: field.map(Into::into),
        element: (kind == EventKind::Counter).then(|| "dev".to_string()),
        t0_ns: t0,
        t1_ns: t0 + 5,
        label: "x".into(),
        value,
    }
}

#[test]
fn events_parquet_schema_exact() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("events.parquet");
    let rows = vec![
        event("b", EventKind::Gap, None, 30, None),
        event("a", EventKind::State, Some("a.state"), 10, Some(2)),
        event("c", EventKind::VoxelBreak, None, 20, None),
        event("d", EventKind::Counter, Some("d.n"), 15, Some(-4)),
    ];
    write_events(&path, &rows).unwrap();

    let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(&path).unwrap()).unwrap();
    let schema = builder.schema().clone();
    let want = [
        ("entry", DataType::Utf8, false),
        ("kind", DataType::Utf8, false),
        ("field", DataType::Utf8, true),
        ("t0_ns", DataType::Int64, false),
        ("t1_ns", DataType::Int64, false),
        ("label", DataType::Utf8, false),
        ("value", DataType::Int64, true),
        ("element", DataType::Utf8, true),
    ];
    assert_eq!(schema.fields().len(), want.len());
    for (f, (name, ty, nullable)) in schema.fields().iter().zip(want) {
        assert_eq!(f.name(), name);
        assert_eq!(f.data_type(), &ty, "{name}");
        assert_eq!(f.is_nullable(), nullable, "{name}");
    }

    let batches: Vec<RecordBatch> = builder.build().unwrap().map(|b| b.unwrap()).collect();
    let total: usize = batches.iter().map(|b| b.num_rows()).sum();
    assert_eq!(total, 4);
    let b = &batches[0];
    let t0 = b.column(3).as_any().downcast_ref::<Int64Array>().unwrap();
    assert_eq!(t0.values().to_vec(), vec![10, 15, 20, 30]);
    let kind = b.column(1).as_any().downcast_ref::<StringArray>().unwrap();
    assert_eq!(
        (0..4).map(|i| kind.value(i)).collect::<Vec<_>>(),
        vec!["state", "counter", "voxel_break", "gap"]
    );
    let field = b.column(2).as_any().downcast_ref::<StringArray>().unwrap();
    assert_eq!(field.value(0), "a.state");
    assert!(field.is_null(2) && field.is_null(3));
    let value = b.column(6).as_any().downcast_ref::<Int64Array>().unwrap();
    assert_eq!(value.value(1), -4);
    assert!(value.is_null(2));
    let element = b.column(7).as_any().downcast_ref::<StringArray>().unwrap();
    assert_eq!(element.value(1), "dev");
    assert!(element.is_null(0) && element.is_null(2) && element.is_null(3));
}

#[test]
fn empty_events_file_has_the_schema() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("events.parquet");
    write_events(&path, &[]).unwrap();
    let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(&path).unwrap()).unwrap();
    assert_eq!(builder.schema().fields().len(), 8);
}
