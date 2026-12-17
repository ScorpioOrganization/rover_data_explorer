//! Flattening of value trees into Arrow tables: a main table per entry, a child table for every
//! message array.

mod child;
mod columns;
mod infer;
mod notes;

use std::collections::BTreeMap;

use arrow::record_batch::RecordBatch;
use rde_formats::{RawRecord, Value};
use rde_schema::{ArrayKind, FieldKind, FieldSemantics, Registry, Resolution, Role, Semantics};

use crate::schema::{ChildTableInfo, FieldInfo, TimingClass, TopicInfo, TopicNote, TopicTiming};
use child::{Counters, Plan, RowCtx, TablePlan, TableState, fill_row};
use columns::{ColKind, ColSpec};

/// The tables of one entry and what the UI is told about them.
#[derive(Debug, Clone, PartialEq)]
pub struct FlattenOutput {
    /// `(table name, batch)`, the main table first; every table has at least one batch.
    pub tables: Vec<(String, RecordBatch)>,
    pub topic: TopicInfo,
}

/// The plan of an entry and the builders that follow it.
struct Core {
    plan: Plan,
    state: Vec<TableState>,
}

impl Core {
    fn new(plan: Plan) -> Self {
        let state = plan.tables.iter().map(TableState::new).collect();
        Core { plan, state }
    }
}

/// Turns the records of one entry into tables, one `push` at a time.
pub struct Flattener {
    entry: String,
    resolution: Resolution,
    /// The columns come from the first records, not from a type.
    inferred: bool,
    /// Kept to name the columns of an inferred schema (units, labels, roles).
    semantics: Option<Semantics>,
    /// Records held until the schema is inferred.
    buffered: Vec<RawRecord>,
    buffered_bytes: usize,
    core: Option<Core>,
    counters: Counters,
    next_row: u64,
    first_ns: Option<i64>,
    last_ns: Option<i64>,
}

impl Flattener {
    /// Records that fix the columns of an entry whose type is unknown.
    pub const INFER_ROWS: usize = 256;

    pub fn new(
        entry: &str,
        resolution: Resolution,
        registry: &Registry,
        semantics: &Semantics,
    ) -> Self {
        let known = resolution
            .full_type
            .as_deref()
            .filter(|t| registry.get(t).is_some());
        let plan = known.map(|t| resolved_plan(entry, t, registry, semantics));
        let inferred = plan.is_none();
        Flattener {
            entry: entry.to_string(),
            resolution,
            inferred,
            semantics: inferred.then(|| semantics.clone()),
            buffered: Vec::new(),
            buffered_bytes: 0,
            core: plan.map(Core::new),
            counters: Counters::default(),
            next_row: 0,
            first_ns: None,
            last_ns: None,
        }
    }

    pub fn push(&mut self, record: &RawRecord) {
        self.first_ns.get_or_insert(record.recv_ns);
        self.last_ns = Some(record.recv_ns);
        if self.core.is_some() {
            self.ingest(record);
            return;
        }
        self.buffered_bytes += approx_size(&record.value) + 16;
        self.buffered.push(record.clone());
        if self.buffered.len() >= Self::INFER_ROWS {
            self.fix_schema();
        }
    }

    /// Estimated size of what is held in memory, buffered records and unwritten rows.
    pub fn buffered_bytes(&self) -> usize {
        self.buffered_bytes
            + self
                .core
                .as_ref()
                .map_or(0, |c| c.state.iter().map(TableState::bytes).sum())
    }

    /// Completed batches so far (main and child tables), oldest first; the caller writes them out.
    /// An entry with an inferred schema has none before its schema is fixed.
    pub fn drain(&mut self) -> Vec<(String, RecordBatch)> {
        let Some(core) = &mut self.core else {
            return Vec::new();
        };
        core.plan
            .tables
            .iter()
            .zip(&mut core.state)
            .filter_map(|(plan, state)| Some((plan.name.clone(), state.take_batch(plan)?)))
            .collect()
    }

    pub fn finish(mut self) -> FlattenOutput {
        if self.core.is_none() {
            self.fix_schema();
        }
        let Some(mut core) = self.core.take() else {
            unreachable!("the schema is fixed");
        };
        let mut tables = Vec::new();
        for (plan, state) in core.plan.tables.iter().zip(&mut core.state) {
            if state.pending() > 0 || !state.emitted {
                tables.push((plan.name.clone(), state.take_batch_or_empty(plan)));
            }
        }
        let topic = self.topic_info(&core);
        FlattenOutput { tables, topic }
    }

    /// Fixes the columns from the buffered records and feeds them in.
    fn fix_schema(&mut self) {
        let mut paths = BTreeMap::new();
        for record in &self.buffered {
            if let Value::Map(fields) = &record.value {
                infer::observe(&mut paths, fields);
            }
        }
        let semantics = self.semantics.take().unwrap_or_default();
        self.core = Some(Core::new(infer::plan_from(&self.entry, &paths, &semantics)));
        self.buffered_bytes = 0;
        for record in std::mem::take(&mut self.buffered) {
            self.ingest(&record);
        }
    }

    fn ingest(&mut self, record: &RawRecord) {
        let Some(core) = &mut self.core else {
            return;
        };
        let row = self.next_row;
        self.next_row += 1;
        let (fields, stamp_ns): (&[(String, Value)], Option<i64>) = match &record.value {
            Value::Map(fields) => (fields, stamp_ns(fields)),
            // The recorder could not deserialize the message and wrote text.
            Value::Text(_) => {
                self.counters.recorder_failed += 1;
                (&[], None)
            }
            Value::Null => (&[], None),
            _ => {
                self.counters.did_not_fit += 1;
                (&[], None)
            }
        };
        let ctx = RowCtx {
            main_row: row,
            t_ns: record.recv_ns,
            stamp_ns,
            idx: 0,
            parent_idx: None,
        };
        let mut path = String::new();
        fill_row(
            &core.plan,
            &mut core.state,
            0,
            fields,
            &ctx,
            &mut self.counters,
            &mut path,
        );
        self.counters.end_record();
    }

    fn topic_info(&self, core: &Core) -> TopicInfo {
        let main = &core.plan.tables[0];
        let has = |a: &str, b: &str| {
            main.cols.iter().any(|c| c.name == a) && main.cols.iter().any(|c| c.name == b)
        };
        let has_stamp =
            has("header.stamp.sec", "header.stamp.nanosec") || has("stamp.sec", "stamp.nanosec");
        let full_type = self.resolution.full_type.clone();
        TopicInfo {
            entry: self.entry.clone(),
            short_type: full_type
                .as_deref()
                .map(|t| t.rsplit('/').next().unwrap_or(t).to_string()),
            full_type,
            resolved_by: self.resolution.how,
            format: String::new(),
            count: self.next_row,
            rate_hz: None,
            first_ns: self.first_ns,
            last_ns: self.last_ns,
            has_stamp,
            // The ingest classifies the timing from the statistics of the entry.
            timing: TopicTiming {
                class: TimingClass::OnChange,
                hold_s: 0.0,
                decided_by: "data".to_string(),
            },
            fields: field_infos(&self.entry, main, &core.state[0]),
            children: core
                .plan
                .tables
                .iter()
                .zip(&core.state)
                .skip(1)
                .map(|(plan, state)| ChildTableInfo {
                    table: plan.name.clone(),
                    field: plan.array_field.clone(),
                    fields: field_infos(&self.entry, plan, state),
                    position: plan.position,
                    element_key: plan.element_key.clone(),
                })
                .collect(),
            notes: self.notes(),
        }
    }

    fn notes(&self) -> Vec<TopicNote> {
        notes::topic_notes(
            self.resolution.how,
            self.resolution.full_type.as_deref(),
            self.inferred,
            &self.counters,
            Self::INFER_ROWS,
        )
    }
}

fn field_infos(entry: &str, plan: &TablePlan, state: &TableState) -> Vec<FieldInfo> {
    plan.cols
        .iter()
        .zip(&state.cols)
        .filter(|(spec, _)| !spec.hidden)
        .map(|(spec, col)| FieldInfo {
            field: format!("{entry}.{}", spec.full_path),
            column: spec.name.clone(),
            ty: spec.kind.column_type(spec.enum_labels.is_some()),
            unit: spec.sem.unit.clone(),
            label: spec.sem.label.clone(),
            enum_labels: spec.enum_labels.clone(),
            role: spec.sem.role,
            derived: false,
            min: col.min(),
            max: col.max(),
            null_count: col.nulls,
        })
        .collect()
}

/// `header.stamp` of a record as nanoseconds, else the top level `stamp`.
fn stamp_ns(fields: &[(String, Value)]) -> Option<i64> {
    fn get<'a>(fields: &'a [(String, Value)], name: &str) -> Option<&'a Value> {
        fields.iter().find(|(n, _)| n == name).map(|(_, v)| v)
    }
    fn integer(v: &Value) -> Option<i128> {
        match v {
            Value::Int(i) => Some(i128::from(*i)),
            Value::UInt(u) => Some(i128::from(*u)),
            _ => None,
        }
    }
    fn time(v: &Value) -> Option<i64> {
        let Value::Map(f) = v else { return None };
        let sec = integer(get(f, "sec")?)?;
        let nanosec = integer(get(f, "nanosec")?)?;
        i64::try_from(sec * 1_000_000_000 + nanosec).ok()
    }
    let from_header = match get(fields, "header") {
        Some(Value::Map(h)) => get(h, "stamp").and_then(time),
        _ => None,
    };
    from_header.or_else(|| get(fields, "stamp").and_then(time))
}

/// A rough size of a value in memory, for the buffer of records that wait for their schema.
fn approx_size(v: &Value) -> usize {
    match v {
        Value::Text(s) => s.len() + 24,
        Value::NumList(l) => l.len() * 8 + 24,
        Value::BoolList(l) => l.len() + 24,
        Value::Bytes(l) => l.len() + 24,
        Value::List(l) => l.iter().map(approx_size).sum::<usize>() + 24,
        Value::Map(m) => {
            m.iter()
                .map(|(k, v)| k.len() + 24 + approx_size(v))
                .sum::<usize>()
                + 24
        }
        _ => 16,
    }
}

/// The plan of an entry whose type the registry knows: every field of the type is a column,
/// in definition order.
fn resolved_plan(entry: &str, full_type: &str, registry: &Registry, semantics: &Semantics) -> Plan {
    let mut builder = ResolvedPlan {
        entry,
        full_type,
        registry,
        semantics,
        plan: Plan::new(entry, false),
        table_types: vec![None],
    };
    builder.add_type(0, full_type, "", "", 0);
    let mut plan = builder.plan;
    if plan.voxel {
        let uint = |name: &str, sem: FieldSemantics, hidden: bool| ColSpec {
            name: name.to_string(),
            full_path: name.to_string(),
            kind: ColKind::UInt,
            lossy_text: false,
            enum_labels: None,
            sem,
            hidden,
        };
        plan.add_col(0, uint("data_offset", FieldSemantics::default(), true));
        plan.add_col(
            0,
            uint(
                "data_len",
                // The stand-in of the payload carries its role, so readers of schema.json
                // (`has_voxels`, the 3D view) find the voxel stream.
                FieldSemantics {
                    unit: Some("B".to_string()),
                    label: Some("data size".to_string()),
                    role: Some(Role::VoxelStream),
                },
                false,
            ),
        );
    }
    plan
}

/// Deeper nesting than this cannot be a real message (ROS forbids recursive types).
const MAX_DEPTH: usize = 32;

struct ResolvedPlan<'a> {
    entry: &'a str,
    full_type: &'a str,
    registry: &'a Registry,
    semantics: &'a Semantics,
    plan: Plan,
    /// The message type of the elements of each child table (`None` for the main table).
    table_types: Vec<Option<String>>,
}

impl ResolvedPlan<'_> {
    /// Adds the fields of `type_name` to `table`: `rel_prefix` is the path inside the table,
    /// `full_prefix` the path from the entry.
    fn add_type(
        &mut self,
        table: usize,
        type_name: &str,
        rel_prefix: &str,
        full_prefix: &str,
        depth: usize,
    ) {
        let Some(ty) = self.registry.get(type_name) else {
            return;
        };
        if depth > MAX_DEPTH {
            return;
        }
        for (position, field) in ty.fields.iter().enumerate() {
            let rel = format!("{rel_prefix}{}", field.name);
            let full = format!("{full_prefix}{}", field.name);
            match (&field.kind, field.array) {
                (FieldKind::Prim(p), ArrayKind::None) => {
                    self.add_leaf(table, rel, full, ColKind::of_prim(*p), true);
                }
                (FieldKind::Prim(p), _) => {
                    self.add_leaf(table, rel, full, ColKind::of_list(*p), false);
                }
                (FieldKind::Msg(inner), ArrayKind::None) => {
                    self.add_type(
                        table,
                        inner,
                        &format!("{rel}."),
                        &format!("{full}."),
                        depth + 1,
                    );
                }
                (FieldKind::Msg(inner), _) => {
                    if let Some(child) = self.plan.add_child(self.entry, table, &full, position) {
                        self.plan.set_array(table, &rel, child);
                        self.table_types.push(Some(inner.clone()));
                        self.add_type(child, inner, "", &format!("{full}[]."), depth + 1);
                        self.plan.tables[child].element_key = self.element_key(child, inner);
                    } else {
                        self.plan.set_unstored(table, &rel);
                    }
                }
            }
        }
    }

    /// The element key of `type_name`, when it is a text or integer column of the child table.
    fn element_key(&self, child: usize, type_name: &str) -> Option<String> {
        let key = self.semantics.element_key(type_name)?;
        let usable = self.plan.tables[child].cols.iter().any(|c| {
            c.name == key && matches!(c.kind, ColKind::Text | ColKind::Int | ColKind::UInt)
        });
        usable.then(|| key.to_string())
    }

    /// Units, labels and roles of a column, per attribute: the entry rule by entry path, then
    /// the rule of the element's own type by the path in the element (child tables), then the
    /// rule of the entry's type by full path, then the name heuristics.
    fn semantics_of(&self, table: usize, name: &str, full_path: &str) -> FieldSemantics {
        let outer = self
            .semantics
            .entry_field(self.entry, Some(self.full_type), full_path);
        let Some(Some(element_type)) = self.table_types.get(table) else {
            return outer;
        };
        let entry_rule = self.semantics.entry_field(self.entry, None, full_path);
        let element = self.semantics.field(Some(element_type), name);
        let outer_type = self.semantics.field(Some(self.full_type), full_path);
        let heuristic = self.semantics.field(None, full_path);
        // A layer that differs from the heuristic result holds a rule of its own.
        fn pick<T: PartialEq + Clone>(layers: [&Option<T>; 3], heuristic: &Option<T>) -> Option<T> {
            layers
                .into_iter()
                .find(|l| *l != heuristic)
                .unwrap_or(heuristic)
                .clone()
        }
        FieldSemantics {
            unit: pick(
                [&entry_rule.unit, &element.unit, &outer_type.unit],
                &heuristic.unit,
            ),
            label: pick(
                [&entry_rule.label, &element.label, &outer_type.label],
                &heuristic.label,
            ),
            role: pick(
                [&entry_rule.role, &element.role, &outer_type.role],
                &heuristic.role,
            ),
        }
    }

    fn add_leaf(
        &mut self,
        table: usize,
        name: String,
        full_path: String,
        kind: ColKind,
        scalar: bool,
    ) {
        let sem = self.semantics_of(table, &name, &full_path);
        if table == 0 && sem.role == Some(Role::VoxelStream) {
            self.plan.voxel = true;
            return;
        }
        let mut kind = kind;
        let mut enum_labels = None;
        if scalar && matches!(kind, ColKind::Int | ColKind::UInt) {
            enum_labels = self.registry.enum_labels(self.full_type, &full_path);
            if enum_labels.is_some() {
                kind = ColKind::Int;
            }
        }
        self.plan.add_col(
            table,
            ColSpec {
                name,
                full_path,
                kind,
                lossy_text: false,
                enum_labels,
                sem,
                hidden: false,
            },
        );
    }
}
