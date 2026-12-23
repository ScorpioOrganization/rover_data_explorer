//! Events of a session: state bands, counter steps, silent gaps and voxel breaks, written to
//! `events.parquet` (interfaces.md "rde-ingest").

use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::path::Path;
use std::sync::Arc;

use arrow::array::{
    Array, ArrayRef, Int64Array, Int64Builder, StringArray, StringBuilder, UInt64Array,
};
use arrow::compute::cast;
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use parquet::arrow::ArrowWriter;
use rde_model::{ChildTableInfo, ColumnType, FieldInfo, TopicNote};
use rde_schema::Role;

use crate::error::IngestError;

/// What an event row describes. The Events query builds the lane from
/// `<kind>:<field>` (`<kind>:<field>@<element>` for a list element).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum EventKind {
    State,
    Counter,
    Gap,
    VoxelBreak,
    /// A valid or invalid stretch of a voxel map.
    VoxelValidity,
    /// The voxel size from the start of a segment on.
    VoxelResolution,
}

impl EventKind {
    /// The text in the `kind` column.
    pub fn as_str(&self) -> &'static str {
        match self {
            EventKind::State => "state",
            EventKind::Counter => "counter",
            EventKind::Gap => "gap",
            EventKind::VoxelBreak => "voxel_break",
            EventKind::VoxelValidity => "voxel_validity",
            EventKind::VoxelResolution => "voxel_resolution",
        }
    }
}

/// One row of `events.parquet`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventRow {
    pub entry: String,
    pub kind: EventKind,
    /// `FieldInfo.field`; `None` for gaps and the voxel kinds.
    pub field: Option<String>,
    /// The list element of a child table field: its key (`left_front`) or index; `None` for a
    /// field of the main table.
    pub element: Option<String>,
    pub t0_ns: i64,
    pub t1_ns: i64,
    pub label: String,
    pub value: Option<i64>,
}

/// A state field of a table.
struct StateField {
    field: String,
    column: String,
    is_bool: bool,
    labels: BTreeMap<i64, String>,
}

/// A counter field of a table.
struct CounterField {
    field: String,
    column: String,
}

/// The fields of a table that give events.
#[derive(Default)]
struct Tracked {
    states: Vec<StateField>,
    counters: Vec<CounterField>,
}

impl Tracked {
    /// The state and counter fields of `fields`. A field with role `State` whose type has no
    /// states (a float, a text) is added to `ignored` instead. A list is left out without that:
    /// a rule for a group of topics (`"*_enabled"`) also meets lists.
    fn new(fields: &[FieldInfo], ignored: &mut Vec<String>) -> Self {
        let mut tracked = Self::default();
        for f in fields {
            if f.role == Some(Role::Counter) {
                tracked.counters.push(CounterField {
                    field: f.field.clone(),
                    column: f.column.clone(),
                });
                continue;
            }
            let state_role = f.role == Some(Role::State);
            let is_state = match f.ty {
                ColumnType::Enum | ColumnType::Bool => true,
                ColumnType::Int | ColumnType::UInt => state_role,
                ColumnType::FloatList | ColumnType::IntList | ColumnType::TextList => false,
                _ => {
                    if state_role {
                        ignored.push(f.field.clone());
                    }
                    false
                }
            };
            if is_state {
                tracked.states.push(StateField {
                    field: f.field.clone(),
                    column: f.column.clone(),
                    is_bool: f.ty == ColumnType::Bool,
                    labels: f
                        .enum_labels
                        .iter()
                        .flatten()
                        .map(|(v, l)| (*v, l.clone()))
                        .collect(),
                });
            }
        }
        tracked
    }

    fn is_empty(&self) -> bool {
        self.states.is_empty() && self.counters.is_empty()
    }

    fn columns(&self, batch: &RecordBatch) -> Columns {
        Columns {
            states: self
                .states
                .iter()
                .map(|f| column_i64(batch, &f.column))
                .collect(),
            counters: self
                .counters
                .iter()
                .map(|f| column_i64(batch, &f.column))
                .collect(),
        }
    }
}

/// The tracked columns of one batch, in the order of `Tracked`; `None` for a missing one.
struct Columns {
    states: Vec<Option<Int64Array>>,
    counters: Vec<Option<Int64Array>>,
}

/// Value of a row, `None` for a null or a missing column.
fn value_at(column: Option<&Int64Array>, row: usize) -> Option<i64> {
    column.filter(|c| !c.is_null(row)).map(|c| c.value(row))
}

/// What is known of the tracked fields of one subject: the main table, or one list element.
struct Runs {
    element: Option<String>,
    /// Start and value of the run in progress, per state field.
    states: Vec<Option<(i64, i64)>>,
    /// Last value, per counter field.
    counters: Vec<Option<i64>>,
    /// The last message (counted from the start of the entry) that had this element.
    seen: u64,
}

impl Runs {
    fn new(tracked: &Tracked, element: Option<String>) -> Self {
        Self {
            element,
            states: vec![None; tracked.states.len()],
            counters: vec![None; tracked.counters.len()],
            seen: 0,
        }
    }

    /// Reads one row at time `t`. Null cells are skipped.
    fn observe(
        &mut self,
        entry: &str,
        tracked: &Tracked,
        columns: &Columns,
        row: usize,
        t: i64,
        out: &mut Vec<EventRow>,
    ) {
        for (i, field) in tracked.states.iter().enumerate() {
            let Some(v) = value_at(columns.states[i].as_ref(), row) else {
                continue;
            };
            match self.states[i] {
                Some((_, current)) if current == v => {}
                run => {
                    if let Some((t0, current)) = run {
                        out.push(state_row(entry, field, &self.element, t0, t, current));
                    }
                    self.states[i] = Some((t, v));
                }
            }
        }
        for (i, field) in tracked.counters.iter().enumerate() {
            let Some(v) = value_at(columns.counters[i].as_ref(), row) else {
                continue;
            };
            if let Some(previous) = self.counters[i]
                && previous != v
            {
                let label = if v < previous {
                    "reset".to_string()
                } else {
                    format!("+{}", v.saturating_sub(previous))
                };
                out.push(EventRow {
                    entry: entry.to_string(),
                    kind: EventKind::Counter,
                    field: Some(field.field.clone()),
                    element: self.element.clone(),
                    t0_ns: t,
                    t1_ns: t,
                    label,
                    value: Some(v),
                });
            }
            self.counters[i] = Some(v);
        }
    }

    /// Ends the state runs in progress at `t`.
    fn end_states(&mut self, entry: &str, tracked: &Tracked, t: i64, out: &mut Vec<EventRow>) {
        for (run, field) in self.states.iter_mut().zip(&tracked.states) {
            if let Some((t0, value)) = run.take() {
                out.push(state_row(entry, field, &self.element, t0, t.max(t0), value));
            }
        }
    }
}

/// One message of the main table: its row and time.
#[derive(Clone, Copy)]
struct Message {
    row: u64,
    t_ns: i64,
}

/// The elements of one child table.
struct ChildTracker {
    table: String,
    /// Column that names an element; `None`: its index does.
    key: Option<String>,
    tracked: Tracked,
    /// In the order the elements were first seen.
    elements: Vec<Runs>,
    by_name: HashMap<String, usize>,
    /// The elements of the last message: only these can have a state run in progress.
    present: Vec<usize>,
    /// Messages read so far.
    messages: u64,
    /// The messages of the last main batch were read.
    settled: bool,
}

impl ChildTracker {
    /// Reads the elements of `messages`, in order; `batch` is `None` when none of them has any.
    /// The rows of a message are next to each other and in the order of the messages, as the
    /// Flattener writes them.
    fn read(
        &mut self,
        entry: &str,
        messages: &[Message],
        batch: Option<&RecordBatch>,
        out: &mut Vec<EventRow>,
    ) {
        self.settled = true;
        let rows = batch.and_then(|b| ElementRows::new(b, self.key.as_deref()));
        let columns = batch.map(|b| self.tracked.columns(b));
        let mut next = 0;
        let mut name = String::new();
        let mut present = Vec::new();
        for message in messages {
            self.messages += 1;
            if let (Some(rows), Some(columns)) = (&rows, &columns) {
                while next < rows.len() && rows.parent_row.value(next) == message.row {
                    rows.name(next, &mut name);
                    let mut at = self.element(&name);
                    if self.elements[at].seen == self.messages {
                        // A second element of this name in one message is another element.
                        let idx = rows.index(next);
                        name.push('#');
                        name.push_str(&idx);
                        at = self.element(&name);
                    }
                    let runs = &mut self.elements[at];
                    runs.seen = self.messages;
                    runs.observe(entry, &self.tracked, columns, next, message.t_ns, out);
                    present.push(at);
                    next += 1;
                }
            }
            // First seen first, whatever the order of the elements in the message.
            present.sort_unstable();
            for &at in &self.present {
                let runs = &mut self.elements[at];
                if runs.seen != self.messages {
                    runs.end_states(entry, &self.tracked, message.t_ns, out);
                }
            }
            std::mem::swap(&mut self.present, &mut present);
            present.clear();
        }
    }

    /// Index in `elements` of the element `name`, added when it is new.
    fn element(&mut self, name: &str) -> usize {
        if let Some(&at) = self.by_name.get(name) {
            return at;
        }
        let at = self.elements.len();
        self.elements
            .push(Runs::new(&self.tracked, Some(name.to_string())));
        self.by_name.insert(name.to_string(), at);
        at
    }
}

/// The columns of a child batch that name its rows.
struct ElementRows {
    parent_row: UInt64Array,
    idx: Int64Array,
    /// Second level tables: index of the outer element.
    parent_idx: Option<Int64Array>,
    key: Option<StringArray>,
}

impl ElementRows {
    fn new(batch: &RecordBatch, key: Option<&str>) -> Option<Self> {
        let parent_row = batch.column_by_name("parent_row")?;
        Some(Self {
            parent_row: parent_row.as_any().downcast_ref::<UInt64Array>()?.clone(),
            idx: column_i64(batch, "idx")?,
            parent_idx: column_i64(batch, "parent_idx"),
            key: key.and_then(|k| {
                let text = cast(batch.column_by_name(k)?, &DataType::Utf8).ok()?;
                text.as_any().downcast_ref::<StringArray>().cloned()
            }),
        })
    }

    fn len(&self) -> usize {
        self.parent_row.len()
    }

    fn index(&self, row: usize) -> String {
        self.idx.value(row).to_string()
    }

    /// The key of the element, or its index when the key is null or empty; inside another
    /// element `<outer index>/<key or index>`.
    fn name(&self, row: usize, name: &mut String) {
        name.clear();
        if let Some(outer) = &self.parent_idx {
            name.push_str(&outer.value(row).to_string());
            name.push('/');
        }
        match &self.key {
            Some(key) if !key.is_null(row) && !key.value(row).is_empty() => {
                name.push_str(key.value(row));
            }
            _ => name.push_str(&self.index(row)),
        }
    }
}

/// Turns the tables of an entry, batch by batch, into state and counter events.
///
/// State fields are those of type `Enum` or `Bool`, and integers with role `State`; counters
/// those with role `Counter` (a counter role wins over the type). Null cells are skipped. The
/// fields of a child table are followed per list element: an element a message lacks ends its
/// state runs at that message, its counters keep their last value.
pub struct EventExtractor {
    entry: String,
    tracked: Tracked,
    main: Runs,
    children: Vec<ChildTracker>,
    /// The messages of the last main batch.
    messages: Vec<Message>,
    /// Fields whose state role was ignored.
    ignored: Vec<String>,
    rows: Vec<EventRow>,
}

impl EventExtractor {
    /// An extractor of the main table fields; see [`Self::with_children`].
    pub fn new(entry: &str, fields: &[FieldInfo]) -> Self {
        let mut ignored = Vec::new();
        let tracked = Tracked::new(fields, &mut ignored);
        Self {
            entry: entry.to_string(),
            main: Runs::new(&tracked, None),
            tracked,
            children: Vec::new(),
            messages: Vec::new(),
            ignored,
            rows: Vec::new(),
        }
    }

    /// Follows the fields of these child tables as well.
    pub fn with_children(mut self, children: &[ChildTableInfo]) -> Self {
        for child in children {
            let tracked = Tracked::new(&child.fields, &mut self.ignored);
            if tracked.is_empty() {
                continue;
            }
            self.children.push(ChildTracker {
                table: child.table.clone(),
                key: child.element_key.clone(),
                tracked,
                elements: Vec::new(),
                by_name: HashMap::new(),
                present: Vec::new(),
                messages: 0,
                settled: true,
            });
        }
        self
    }

    /// The note `state_role_ignored` of every field whose role `state` gives no events.
    pub fn notes(&self) -> Vec<TopicNote> {
        self.ignored
            .iter()
            .map(|field| TopicNote {
                code: "state_role_ignored".to_string(),
                params: serde_json::json!({ "field": field }),
            })
            .collect()
    }

    /// Reads the next row group of the main table, in row order. A batch without the `t_ns`
    /// column, or without a tracked column, contributes nothing for it.
    pub fn consume(&mut self, main: &RecordBatch) {
        self.settle_children();
        let Some(times) = column_i64(main, "t_ns") else {
            return;
        };
        let columns = self.tracked.columns(main);
        for i in (0..times.len()).filter(|&i| !times.is_null(i)) {
            self.main.observe(
                &self.entry,
                &self.tracked,
                &columns,
                i,
                times.value(i),
                &mut self.rows,
            );
        }
        if self.children.is_empty() {
            return;
        }
        let rows = main
            .column_by_name("row")
            .and_then(|c| c.as_any().downcast_ref::<UInt64Array>());
        if let Some(rows) = rows {
            self.messages.extend((0..rows.len()).map(|i| Message {
                row: rows.value(i),
                t_ns: times.value(i),
            }));
        }
        for child in &mut self.children {
            child.settled = false;
        }
    }

    /// Reads the elements of the messages of the last main batch. A table that gets no batch
    /// until the next `consume` has no elements in them.
    pub fn consume_child(&mut self, table: &str, batch: &RecordBatch) {
        if let Some(child) = self.children.iter_mut().find(|c| c.table == table) {
            child.read(&self.entry, &self.messages, Some(batch), &mut self.rows);
        }
    }

    /// The child tables without a batch for the last messages had no elements in them.
    fn settle_children(&mut self) {
        for child in self.children.iter_mut().filter(|c| !c.settled) {
            child.read(&self.entry, &self.messages, None, &mut self.rows);
        }
        self.messages.clear();
    }

    /// Closes the open state runs at `session_end_ns` and returns every row sorted by `t0_ns`
    /// (rows with equal `t0_ns` keep their order).
    pub fn finish(mut self, session_end_ns: i64) -> Vec<EventRow> {
        self.settle_children();
        self.main
            .end_states(&self.entry, &self.tracked, session_end_ns, &mut self.rows);
        for child in &mut self.children {
            for runs in &mut child.elements {
                runs.end_states(&self.entry, &child.tracked, session_end_ns, &mut self.rows);
            }
        }
        self.rows.sort_by_key(|r| r.t0_ns);
        self.rows
    }
}

fn state_row(
    entry: &str,
    field: &StateField,
    element: &Option<String>,
    t0: i64,
    t1: i64,
    value: i64,
) -> EventRow {
    let label = if field.is_bool {
        (value != 0).to_string()
    } else {
        field
            .labels
            .get(&value)
            .cloned()
            .unwrap_or_else(|| value.to_string())
    };
    EventRow {
        entry: entry.to_string(),
        kind: EventKind::State,
        field: Some(field.field.clone()),
        element: element.clone(),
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
            element: None,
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
        Field::new("element", DataType::Utf8, true),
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
    let mut element = StringBuilder::new();
    for r in sorted {
        entry.append_value(&r.entry);
        kind.append_value(r.kind.as_str());
        field.append_option(r.field.as_deref());
        t0.append_value(r.t0_ns);
        t1.append_value(r.t1_ns);
        label.append_value(&r.label);
        value.append_option(r.value);
        element.append_option(r.element.as_deref());
    }
    let columns: Vec<ArrayRef> = vec![
        Arc::new(entry.finish()),
        Arc::new(kind.finish()),
        Arc::new(field.finish()),
        Arc::new(t0.finish()),
        Arc::new(t1.finish()),
        Arc::new(label.finish()),
        Arc::new(value.finish()),
        Arc::new(element.finish()),
    ];
    let schema = Arc::new(events_schema());
    let batch = RecordBatch::try_new(Arc::clone(&schema), columns).map_err(parquet_err)?;

    let file = File::create(path)?;
    let mut writer = ArrowWriter::try_new(file, schema, None).map_err(parquet_err)?;
    writer.write(&batch).map_err(parquet_err)?;
    writer.close().map_err(parquet_err)?;
    Ok(())
}
