//! Events of a session: state bands, counter steps, silent gaps and voxel breaks, written to
//! `events.parquet` (interfaces.md "rde-ingest").

use std::collections::BTreeMap;
use std::fs::File;
use std::path::Path;
use std::sync::Arc;

use arrow::array::{Array, ArrayRef, Int64Array, Int64Builder, StringBuilder};
use arrow::compute::cast;
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use parquet::arrow::ArrowWriter;
use rde_model::{ColumnType, FieldInfo};
use rde_schema::Role;

use crate::error::IngestError;

/// What an event row describes. The Events query builds the lane from `<kind>:<field>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum EventKind {
    State,
    Counter,
    Gap,
    VoxelBreak,
}

impl EventKind {
    /// The text in the `kind` column.
    pub fn as_str(&self) -> &'static str {
        match self {
            EventKind::State => "state",
            EventKind::Counter => "counter",
            EventKind::Gap => "gap",
            EventKind::VoxelBreak => "voxel_break",
        }
    }
}

/// One row of `events.parquet`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventRow {
    pub entry: String,
    pub kind: EventKind,
    /// `FieldInfo.field`; `None` for gaps and voxel breaks.
    pub field: Option<String>,
    pub t0_ns: i64,
    pub t1_ns: i64,
    pub label: String,
    pub value: Option<i64>,
}

struct StateTracker {
    field: String,
    column: String,
    is_bool: bool,
    labels: BTreeMap<i64, String>,
    /// Start and value of the run in progress.
    current: Option<(i64, i64)>,
}

struct CounterTracker {
    field: String,
    column: String,
    previous: Option<i64>,
}

/// Turns the main table of an entry, batch by batch, into state and counter events.
///
/// State fields are those of type `Enum` or `Bool` or with role `State`, counters those with role
/// `Counter` (a counter role wins over the type). Null cells are skipped.
pub struct EventExtractor {
    entry: String,
    states: Vec<StateTracker>,
    counters: Vec<CounterTracker>,
    rows: Vec<EventRow>,
}

impl EventExtractor {
    pub fn new(entry: &str, fields: &[FieldInfo]) -> Self {
        let mut states = Vec::new();
        let mut counters = Vec::new();
        for f in fields {
            if f.role == Some(Role::Counter) {
                counters.push(CounterTracker {
                    field: f.field.clone(),
                    column: f.column.clone(),
                    previous: None,
                });
            } else if matches!(f.ty, ColumnType::Enum | ColumnType::Bool)
                || f.role == Some(Role::State)
            {
                states.push(StateTracker {
                    field: f.field.clone(),
                    column: f.column.clone(),
                    is_bool: f.ty == ColumnType::Bool,
                    labels: f
                        .enum_labels
                        .iter()
                        .flatten()
                        .map(|(v, l)| (*v, l.clone()))
                        .collect(),
                    current: None,
                });
            }
        }
        Self {
            entry: entry.to_string(),
            states,
            counters,
            rows: Vec::new(),
        }
    }

    /// Reads the next row group of the main table, in row order. A batch without the `t_ns`
    /// column, or without a tracked column, contributes nothing for it.
    pub fn consume(&mut self, main: &RecordBatch) {
        let Some(times) = column_i64(main, "t_ns") else {
            return;
        };
        for tracker in &mut self.states {
            let Some(values) = column_i64(main, &tracker.column) else {
                continue;
            };
            for i in 0..values.len() {
                if values.is_null(i) || times.is_null(i) {
                    continue;
                }
                let (t, v) = (times.value(i), values.value(i));
                match tracker.current {
                    Some((_, current)) if current == v => {}
                    Some((t0, current)) => {
                        self.rows
                            .push(state_row(&self.entry, tracker, t0, t, current));
                        tracker.current = Some((t, v));
                    }
                    None => tracker.current = Some((t, v)),
                }
            }
        }
        for tracker in &mut self.counters {
            let Some(values) = column_i64(main, &tracker.column) else {
                continue;
            };
            for i in 0..values.len() {
                if values.is_null(i) || times.is_null(i) {
                    continue;
                }
                let (t, v) = (times.value(i), values.value(i));
                if let Some(previous) = tracker.previous
                    && previous != v
                {
                    let label = if v < previous {
                        "reset".to_string()
                    } else {
                        format!("+{}", v.saturating_sub(previous))
                    };
                    self.rows.push(EventRow {
                        entry: self.entry.clone(),
                        kind: EventKind::Counter,
                        field: Some(tracker.field.clone()),
                        t0_ns: t,
                        t1_ns: t,
                        label,
                        value: Some(v),
                    });
                }
                tracker.previous = Some(v);
            }
        }
    }

    /// Closes the open state runs at `session_end_ns` and returns every row sorted by `t0_ns`
    /// (rows with equal `t0_ns` keep their order).
    pub fn finish(mut self, session_end_ns: i64) -> Vec<EventRow> {
        for tracker in &self.states {
            if let Some((t0, value)) = tracker.current {
                let t1 = session_end_ns.max(t0);
                self.rows
                    .push(state_row(&self.entry, tracker, t0, t1, value));
            }
        }
        self.rows.sort_by_key(|r| r.t0_ns);
        self.rows
    }
}

fn state_row(entry: &str, tracker: &StateTracker, t0: i64, t1: i64, value: i64) -> EventRow {
    let label = if tracker.is_bool {
        (value != 0).to_string()
    } else {
        tracker
            .labels
            .get(&value)
            .cloned()
            .unwrap_or_else(|| value.to_string())
    };
    EventRow {
        entry: entry.to_string(),
        kind: EventKind::State,
        field: Some(tracker.field.clone()),
        t0_ns: t0,
        t1_ns: t1,
        label,
        value: Some(value),
    }
}

/// The column as Int64 (booleans become 0 and 1, other integers are widened); `None` when it is
/// missing or not numeric.
fn column_i64(batch: &RecordBatch, name: &str) -> Option<Int64Array> {
    let column = batch.column_by_name(name)?;
    let casted: ArrayRef = cast(column, &DataType::Int64).ok()?;
    casted.as_any().downcast_ref::<Int64Array>().cloned()
}

/// One `gap` row per silence of a periodic topic.
pub fn gap_rows(entry: &str, gaps: &[(i64, i64)]) -> Vec<EventRow> {
    gaps.iter()
        .map(|(t0, t1)| EventRow {
            entry: entry.to_string(),
            kind: EventKind::Gap,
            field: None,
            t0_ns: *t0,
            t1_ns: *t1,
            label: "silent".to_string(),
            value: None,
        })
        .collect()
}

fn events_schema() -> Schema {
    Schema::new(vec![
        Field::new("entry", DataType::Utf8, false),
        Field::new("kind", DataType::Utf8, false),
        Field::new("field", DataType::Utf8, true),
        Field::new("t0_ns", DataType::Int64, false),
        Field::new("t1_ns", DataType::Int64, false),
        Field::new("label", DataType::Utf8, false),
        Field::new("value", DataType::Int64, true),
    ])
}

fn parquet_err(e: impl std::fmt::Display) -> IngestError {
    IngestError::Parquet(e.to_string())
}

/// Writes `events.parquet`, rows sorted by `t0_ns` (stable, so equal times keep their order).
pub fn write_events(path: &Path, rows: &[EventRow]) -> Result<(), IngestError> {
    let mut sorted: Vec<&EventRow> = rows.iter().collect();
    sorted.sort_by_key(|r| r.t0_ns);

    let mut entry = StringBuilder::new();
    let mut kind = StringBuilder::new();
    let mut field = StringBuilder::new();
    let mut t0 = Int64Builder::new();
    let mut t1 = Int64Builder::new();
    let mut label = StringBuilder::new();
    let mut value = Int64Builder::new();
    for r in sorted {
        entry.append_value(&r.entry);
        kind.append_value(r.kind.as_str());
        field.append_option(r.field.as_deref());
        t0.append_value(r.t0_ns);
        t1.append_value(r.t1_ns);
        label.append_value(&r.label);
        value.append_option(r.value);
    }
    let columns: Vec<ArrayRef> = vec![
        Arc::new(entry.finish()),
        Arc::new(kind.finish()),
        Arc::new(field.finish()),
        Arc::new(t0.finish()),
        Arc::new(t1.finish()),
        Arc::new(label.finish()),
        Arc::new(value.finish()),
    ];
    let schema = Arc::new(events_schema());
    let batch = RecordBatch::try_new(Arc::clone(&schema), columns).map_err(parquet_err)?;

    let file = File::create(path)?;
    let mut writer = ArrowWriter::try_new(file, schema, None).map_err(parquet_err)?;
    writer.write(&batch).map_err(parquet_err)?;
    writer.close().map_err(parquet_err)?;
    Ok(())
}
