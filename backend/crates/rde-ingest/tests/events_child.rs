//! Events of list elements: trackers per (child field, element), the element named by the key
//! field of its type, else by its index (M3.25).

use std::fs::File;
use std::path::Path;
use std::sync::Arc;

use arrow::array::{
    ArrayRef, BooleanArray, Float64Array, Int64Array, RecordBatch, StringArray, UInt32Array,
    UInt64Array,
};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_formats::open_source;
use rde_ingest::{
    CacheDir, EventExtractor, EventKind, EventRow, IngestEvent, IngestOptions, ProgressSink,
    SessionKey, TimingConfig, ingest,
};
use rde_model::{ChildTableInfo, ColumnType, FieldInfo, SessionSchema};
use rde_schema::{Registry, Role, Semantics};

const S: i64 = 1_000_000_000;
const ENTRY: &str = "rover_can_driver_devices_status";
const TABLE: &str = "rover_can_driver_devices_status__data";
const COUNTER: &str = "rover_can_driver_devices_status.data[].restart_counter";
const ALIVE: &str = "rover_can_driver_devices_status.data[].alive";

fn field(path: &str, column: &str, ty: ColumnType, role: Option<Role>) -> FieldInfo {
    FieldInfo {
        field: format!("{ENTRY}.{path}"),
        column: column.to_string(),
        ty,
        unit: None,
        label: None,
        enum_labels: None,
        role,
        derived: false,
        min: None,
        max: None,
        null_count: 0,
    }
}

fn devices(element_key: Option<&str>) -> ChildTableInfo {
    ChildTableInfo {
        table: TABLE.to_string(),
        field: format!("{ENTRY}.data[]"),
        fields: vec![
            field("data[].device_name", "device_name", ColumnType::Text, None),
            field(
                "data[].restart_counter",
                "restart_counter",
                ColumnType::UInt,
                Some(Role::Counter),
            ),
            field("data[].alive", "alive", ColumnType::Bool, None),
        ],
        position: 0,
        element_key: element_key.map(str::to_string),
    }
}

/// Messages `first_row..` of the main table at the given times.
fn messages(first_row: u64, times: &[i64]) -> RecordBatch {
    let rows = UInt64Array::from_iter_values(first_row..first_row + times.len() as u64);
    RecordBatch::try_from_iter(vec![
        ("row", Arc::new(rows) as ArrayRef),
        ("t_ns", Arc::new(Int64Array::from(times.to_vec()))),
    ])
    .unwrap()
}

/// One element: message row, its time, index in the list, device name, counter, alive.
type Element = (u64, i64, u32, Option<&'static str>, u64, bool);

fn elements(rows: &[Element]) -> RecordBatch {
    let column = |a: ArrayRef| a;
    RecordBatch::try_from_iter_with_nullable(vec![
        (
            "parent_row",
            column(Arc::new(UInt64Array::from_iter_values(
                rows.iter().map(|r| r.0),
            ))),
            false,
        ),
        (
            "t_ns",
            column(Arc::new(Int64Array::from_iter_values(
                rows.iter().map(|r| r.1),
            ))),
            false,
        ),
        (
            "idx",
            column(Arc::new(UInt32Array::from_iter_values(
                rows.iter().map(|r| r.2),
            ))),
            false,
        ),
        (
            "device_name",
            column(Arc::new(StringArray::from_iter(rows.iter().map(|r| r.3)))),
            true,
        ),
        (
            "restart_counter",
            column(Arc::new(UInt64Array::from_iter_values(
                rows.iter().map(|r| r.4),
            ))),
            true,
        ),
        (
            "alive",
            column(Arc::new(BooleanArray::from_iter(
                rows.iter().map(|r| Some(r.5)),
            ))),
            true,
        ),
    ])
    .unwrap()
}

fn extractor(element_key: Option<&str>) -> EventExtractor {
    EventExtractor::new(ENTRY, &[]).with_children(&[devices(element_key)])
}

/// `(element, t0, t1, label)` of the rows of one kind.
fn of_kind(rows: &[EventRow], kind: EventKind) -> Vec<(&str, i64, i64, &str)> {
    rows.iter()
        .filter(|r| r.kind == kind)
        .map(|r| {
            (
                r.element.as_deref().expect("an element"),
                r.t0_ns,
                r.t1_ns,
                r.label.as_str(),
            )
        })
        .collect()
}

#[test]
fn counter_of_a_child_field_gives_one_lane_per_element_key() {
    let mut ex = extractor(Some("device_name"));
    ex.consume(&messages(0, &[0, S, 2 * S]));
    // The order of the devices changes between the messages: the key names them, not the index.
    ex.consume_child(
        TABLE,
        &elements(&[
            (0, 0, 0, Some("left_front"), 5, true),
            (0, 0, 1, Some("right_front"), 0, true),
            (1, S, 0, Some("right_front"), 0, true),
            (1, S, 1, Some("left_front"), 5, true),
            (2, 2 * S, 0, Some("left_front"), 5, true),
            (2, 2 * S, 1, Some("right_front"), 1, true),
        ]),
    );
    let rows = ex.finish(10 * S);
    let counters: Vec<&EventRow> = rows
        .iter()
        .filter(|r| r.kind == EventKind::Counter)
        .collect();
    assert_eq!(
        counters,
        [&EventRow {
            entry: ENTRY.to_string(),
            kind: EventKind::Counter,
            field: Some(COUNTER.to_string()),
            element: Some("right_front".to_string()),
            t0_ns: 2 * S,
            t1_ns: 2 * S,
            label: "+1".to_string(),
            value: Some(1),
        }]
    );
    let states = of_kind(&rows, EventKind::State);
    assert_eq!(
        states,
        [
            ("left_front", 0, 10 * S, "true"),
            ("right_front", 0, 10 * S, "true")
        ]
    );
    assert!(
        rows.iter()
            .filter(|r| r.kind == EventKind::State)
            .all(|r| r.field.as_deref() == Some(ALIVE))
    );
}

#[test]
fn without_element_key_the_index_names_the_element() {
    let mut ex = extractor(None);
    ex.consume(&messages(0, &[0, S]));
    ex.consume_child(
        TABLE,
        &elements(&[
            (0, 0, 0, Some("a"), 0, true),
            (0, 0, 1, Some("b"), 0, true),
            (1, S, 0, Some("a"), 0, true),
            (1, S, 1, Some("b"), 3, true),
        ]),
    );
    let rows = ex.finish(S);
    assert_eq!(
        of_kind(&rows, EventKind::Counter),
        [("1", S, S, "+3")],
        "{rows:?}"
    );
}

#[test]
fn an_empty_or_repeated_key_is_told_apart_by_the_index() {
    let mut ex = extractor(Some("device_name"));
    ex.consume(&messages(0, &[0, S]));
    let message = |row: u64, t: i64| -> [Element; 4] {
        [
            (row, t, 0, Some("a"), 0, true),
            (row, t, 1, Some("a"), 7, false),
            (row, t, 2, Some(""), 1, true),
            (row, t, 3, None, 2, true),
        ]
    };
    ex.consume_child(TABLE, &elements(&[message(0, 0), message(1, S)].concat()));
    let rows = ex.finish(2 * S);
    // Two devices of one name must not read as one device that changes twice per message.
    assert!(of_kind(&rows, EventKind::Counter).is_empty(), "{rows:?}");
    assert_eq!(
        of_kind(&rows, EventKind::State),
        [
            ("a", 0, 2 * S, "true"),
            ("a#1", 0, 2 * S, "false"),
            ("2", 0, 2 * S, "true"),
            ("3", 0, 2 * S, "true"),
        ]
    );
}

#[test]
fn an_absent_element_ends_its_state_run() {
    let mut ex = extractor(Some("device_name"));
    ex.consume(&messages(0, &[0, S, 2 * S, 3 * S]));
    ex.consume_child(
        TABLE,
        &elements(&[
            (0, 0, 0, Some("left"), 1, true),
            (0, 0, 1, Some("right"), 1, true),
            (1, S, 0, Some("left"), 1, true),
            (2, 2 * S, 0, Some("left"), 1, true),
            (3, 3 * S, 0, Some("left"), 1, true),
            (3, 3 * S, 1, Some("right"), 3, true),
        ]),
    );
    let rows = ex.finish(5 * S);
    assert_eq!(
        of_kind(&rows, EventKind::State),
        [
            ("right", 0, S, "true"),
            ("left", 0, 5 * S, "true"),
            ("right", 3 * S, 5 * S, "true")
        ]
    );
    // The counter kept its last value over the absence.
    assert_eq!(
        of_kind(&rows, EventKind::Counter),
        [("right", 3 * S, 3 * S, "+2")]
    );
}

#[test]
fn many_elements_that_never_come_back_stay_fast() {
    const MESSAGES: u64 = 20_000;
    let mut ex = extractor(Some("restart_counter"));
    let at = |row: u64| i64::try_from(row).unwrap() * S;
    let rows: Vec<u64> = (0..MESSAGES).collect();
    let started = std::time::Instant::now();
    for chunk in rows.chunks(1000) {
        let times: Vec<i64> = chunk.iter().map(|&r| at(r)).collect();
        ex.consume(&messages(chunk[0], &times));
        // An integer key, a new one in every message.
        let batch: Vec<Element> = chunk
            .iter()
            .map(|&r| (r, at(r), 0, None, r, true))
            .collect();
        ex.consume_child(TABLE, &elements(&batch));
    }
    let rows = ex.finish(at(MESSAGES));
    assert_eq!(rows.len() as u64, MESSAGES);
    assert!(
        rows.iter()
            .all(|r| r.t1_ns - r.t0_ns == S && r.element == Some((r.t0_ns / S).to_string()))
    );
    // A visit of every element per message takes many times longer, also in a debug build.
    assert!(
        started.elapsed().as_secs_f64() < 5.0,
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn messages_without_any_element_end_the_runs_across_batches() {
    let mut ex = extractor(Some("device_name"));
    ex.consume(&messages(0, &[0]));
    ex.consume_child(TABLE, &elements(&[(0, 0, 0, Some("left"), 1, true)]));
    // Two messages with an empty list: the child table has no batch at all.
    ex.consume(&messages(1, &[S, 2 * S]));
    ex.consume(&messages(3, &[3 * S]));
    ex.consume_child(TABLE, &elements(&[(3, 3 * S, 0, Some("left"), 1, true)]));
    ex.consume(&messages(4, &[4 * S]));
    let rows = ex.finish(9 * S);
    assert_eq!(
        of_kind(&rows, EventKind::State),
        [("left", 0, S, "true"), ("left", 3 * S, 4 * S, "true")]
    );
}

#[test]
fn elements_of_a_second_level_list_are_named_with_their_outer_index() {
    let mut inner = devices(None);
    inner.table = "e__a__b".to_string();
    let mut ex = EventExtractor::new(ENTRY, &[]).with_children(&[inner]);
    ex.consume(&messages(0, &[0]));
    let batch = elements(&[(0, 0, 0, None, 0, true), (0, 0, 0, None, 0, false)]);
    let mut columns: Vec<(String, ArrayRef)> = batch
        .schema()
        .fields()
        .iter()
        .zip(batch.columns())
        .map(|(f, c)| (f.name().clone(), Arc::clone(c)))
        .collect();
    columns.push((
        "parent_idx".to_string(),
        Arc::new(UInt32Array::from(vec![0u32, 1])),
    ));
    ex.consume_child("e__a__b", &RecordBatch::try_from_iter(columns).unwrap());
    let rows = ex.finish(S);
    assert_eq!(
        of_kind(&rows, EventKind::State),
        [("0/0", 0, S, "true"), ("1/0", 0, S, "false")]
    );
}

#[test]
fn state_role_on_a_float_column_gives_a_note_and_no_events() {
    let state = |ty| field("level", "level", ty, Some(Role::State));
    let mut ex = EventExtractor::new(ENTRY, &[state(ColumnType::Float)]);
    ex.consume(
        &RecordBatch::try_from_iter(vec![
            ("t_ns", Arc::new(Int64Array::from(vec![0, S])) as ArrayRef),
            ("level", Arc::new(Float64Array::from(vec![0.2, 1.7]))),
        ])
        .unwrap(),
    );
    let notes = ex.notes();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].code, "state_role_ignored");
    assert_eq!(
        notes[0].params,
        serde_json::json!({ "field": format!("{ENTRY}.level") })
    );
    assert!(ex.finish(2 * S).is_empty());

    for ty in [ColumnType::Int, ColumnType::UInt, ColumnType::Bool] {
        assert!(
            EventExtractor::new(ENTRY, &[state(ty)]).notes().is_empty(),
            "{ty:?}"
        );
    }
    let mut child = devices(None);
    child.fields[0].role = Some(Role::State);
    let ex = EventExtractor::new(ENTRY, &[]).with_children(&[child]);
    assert_eq!(ex.notes().len(), 1, "a text field of a list element");
}

struct NoProgress;

impl ProgressSink for NoProgress {
    fn event(&self, _key: &SessionKey, _event: IngestEvent) {}
}

/// `(field, element, label, value)` of the event rows of the CAN device status in a cache.
fn device_events(path: &Path) -> Vec<(String, String, String, i64)> {
    let reader = ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap())
        .unwrap()
        .build()
        .unwrap();
    let mut out = Vec::new();
    for batch in reader.map(Result::unwrap) {
        let text = |name: &str| {
            let column = batch.column_by_name(name).unwrap();
            column
                .as_any()
                .downcast_ref::<StringArray>()
                .unwrap()
                .clone()
        };
        let (entry, field, element, label) =
            (text("entry"), text("field"), text("element"), text("label"));
        let value = batch.column_by_name("value").unwrap();
        let value = value.as_any().downcast_ref::<Int64Array>().unwrap();
        for i in (0..batch.num_rows()).filter(|&i| entry.value(i) == ENTRY) {
            out.push((
                field.value(i).to_string(),
                element.value(i).to_string(),
                label.value(i).to_string(),
                value.value(i),
            ));
        }
    }
    out
}

/// The whole pipeline on the sample session, where the board `mast` restarts once: with a
/// budget small enough to hand the tables over in many batches the events are the same.
#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn the_restart_of_a_device_in_the_sample_session_is_one_event_of_that_device() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let archive = std::fs::read_dir(repo.join("fixtures/sample"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.to_string_lossy().ends_with(".tar.xz"))
        .expect("the sample archive");
    let run = |memory_budget_mib: u64, threads: usize| {
        let options = IngestOptions {
            memory_budget_mib,
            threads,
            timing: TimingConfig::default(),
            voxels: rde_ingest::VoxelConfig::default(),
            registry: Arc::new(Registry::load(&repo.join("schemas/msgs")).unwrap()),
            semantics: Arc::new(Semantics::load(&repo.join("schemas/semantics")).unwrap()),
        };
        let tmp = tempfile::tempdir().unwrap();
        let cache = CacheDir::new(tmp.path().to_path_buf());
        let source = open_source(&archive).unwrap();
        let report = ingest(source.as_ref(), &cache, &options, &NoProgress).unwrap();
        let session = cache.session(&report.session_key);
        let table = File::open(session.table_path(TABLE)).unwrap();
        let table = ParquetRecordBatchReaderBuilder::try_new(table).unwrap();
        let schema: SessionSchema =
            serde_json::from_slice(&std::fs::read(session.schema_path()).unwrap()).unwrap();
        // No rule of ours names a state field that cannot be one.
        for topic in &schema.topics {
            let ignored = topic.notes.iter().any(|n| n.code == "state_role_ignored");
            assert!(!ignored, "{}", topic.entry);
        }
        (
            device_events(&session.events_path()),
            table.metadata().num_row_groups(),
        )
    };
    let (events, _) = run(512, 2);
    let counters: Vec<_> = events.iter().filter(|e| e.0 == COUNTER).collect();
    assert_eq!(
        counters,
        [&(COUNTER.to_string(), "mast".to_string(), "+1".to_string(), 1)]
    );
    let heartbeat: Vec<&str> = events
        .iter()
        .filter(|e| e.0.ends_with("any_heartbeat_received") && e.1 == "mast")
        .map(|e| e.2.as_str())
        .collect();
    assert_eq!(heartbeat, ["true", "false", "true"]);

    let sorted = |mut rows: Vec<(String, String, String, i64)>| {
        rows.sort();
        rows
    };
    let (small, row_groups) = run(1, 16);
    assert!(row_groups > 1, "one batch tests nothing");
    assert_eq!(sorted(small), sorted(events));
}
