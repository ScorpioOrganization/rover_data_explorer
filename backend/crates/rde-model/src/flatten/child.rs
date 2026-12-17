//! Tables of an entry: the plan (main table and the child tables of message arrays), the builders
//! that fill them and the walk over a record that feeds them.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use arrow::array::{ArrayRef, Int64Builder, UInt32Builder, UInt64Builder};
use arrow::record_batch::RecordBatch;
use rde_formats::Value;
use rde_schema::EMPTY_MESSAGE_PLACEHOLDER;

use super::columns::{ColSpec, ColState};

/// How deep message arrays are stored as tables: a child table, and a table of the message arrays
/// inside its elements. Deeper arrays are not stored.
pub(crate) const MAX_LEVEL: u8 = 2;

/// Where the fields of a message go: a column, a nested message and/or a child table.
#[derive(Debug, Default)]
pub(crate) struct Node {
    pub col: Option<usize>,
    pub sub: Option<Tree>,
    pub array: Option<usize>,
    /// A message array nested too deep to be a table: its elements are reported, not stored.
    pub unstored: bool,
}

/// Lookup of the fields of one message by name.
#[derive(Debug, Default)]
pub(crate) struct Tree {
    pub children: HashMap<String, Node>,
}

/// One table: its columns and where each field of a record goes.
#[derive(Debug)]
pub(crate) struct TablePlan {
    pub name: String,
    /// 0 for the main table, 1 for a child table, 2 for a table inside an element.
    pub level: u8,
    /// The message array field as a `FieldRef` (`entry.a[].b[]`), empty for the main table.
    pub array_field: String,
    /// Index of the array among the fields of its object.
    pub position: u32,
    /// Column that names an element, when its type has one.
    pub element_key: Option<String>,
    pub cols: Vec<ColSpec>,
    pub tree: Tree,
}

/// Every table of an entry; the main table is first, child tables follow in discovery order.
#[derive(Debug)]
pub(crate) struct Plan {
    pub tables: Vec<TablePlan>,
    /// The schema was inferred, so a field the plan does not know is a late field.
    pub infer: bool,
    /// The payload field of a voxel stream has no column; `data_offset` and `data_len` stand in.
    pub voxel: bool,
}

impl Plan {
    pub(crate) fn new(entry: &str, infer: bool) -> Self {
        let mut plan = Plan {
            tables: Vec::new(),
            infer,
            voxel: false,
        };
        plan.tables.push(TablePlan {
            name: entry.to_string(),
            level: 0,
            array_field: String::new(),
            position: 0,
            element_key: None,
            cols: Vec::new(),
            tree: Tree::default(),
        });
        plan
    }

    /// A child table for the message array field at `array_path` (from the entry, `[]` after
    /// message arrays: `a[].b`) of `parent`; `position` is its index among the fields of its
    /// object. `None` when the arrays are nested too deep.
    pub(crate) fn add_child(
        &mut self,
        entry: &str,
        parent: usize,
        array_path: &str,
        position: usize,
    ) -> Option<usize> {
        let level = self.tables[parent].level + 1;
        if level > MAX_LEVEL {
            return None;
        }
        // `a[].b` names the table `<entry>__a__b`.
        let name = format!(
            "{entry}__{}",
            array_path.replace("[]", "").replace('.', "__")
        );
        self.tables.push(TablePlan {
            name,
            level,
            array_field: format!("{entry}.{array_path}[]"),
            position: u32::try_from(position).unwrap_or(u32::MAX),
            element_key: None,
            cols: Vec::new(),
            tree: Tree::default(),
        });
        Some(self.tables.len() - 1)
    }

    fn node_at<'a>(tree: &'a mut Tree, path: &str) -> &'a mut Node {
        let mut segments = path.split('.').peekable();
        let mut tree = tree;
        loop {
            let Some(segment) = segments.next() else {
                unreachable!("a path has at least one segment");
            };
            let node = tree.children.entry(segment.to_string()).or_default();
            if segments.peek().is_none() {
                return node;
            }
            tree = node.sub.get_or_insert_with(Tree::default);
        }
    }

    /// Adds a column; its name is the path in the table, which routes the values to it.
    pub(crate) fn add_col(&mut self, table: usize, spec: ColSpec) {
        let t = &mut self.tables[table];
        let index = t.cols.len();
        Self::node_at(&mut t.tree, &spec.name).col = Some(index);
        t.cols.push(spec);
    }

    /// Marks the message array at `path` (in the table) as not stored (nested too deep).
    pub(crate) fn set_unstored(&mut self, table: usize, path: &str) {
        Self::node_at(&mut self.tables[table].tree, path).unstored = true;
    }

    /// Routes the message array at `path` (in the table) to the child table.
    pub(crate) fn set_array(&mut self, table: usize, path: &str, child: usize) {
        Self::node_at(&mut self.tables[table].tree, path).array = Some(child);
    }
}

/// What a table row is told besides the values of its fields.
pub(crate) struct RowCtx {
    /// Row of the main table (the parent row of every child row).
    pub main_row: u64,
    pub t_ns: i64,
    /// Main table only.
    pub stamp_ns: Option<i64>,
    /// Position of the element in its list (child tables).
    pub idx: u32,
    /// Position of the outer element, for tables inside an element.
    pub parent_idx: Option<u32>,
}

/// Things the walk over the records counts for the topic notes.
#[derive(Debug, Default)]
pub(crate) struct Counters {
    pub did_not_fit: u64,
    pub recorder_failed: u64,
    /// Paths a record had that the inferred schema does not store, with the number of records.
    pub late: BTreeMap<String, u64>,
    record_late: BTreeSet<String>,
    /// Paths a record had that the resolved type lacks (the values are dropped).
    pub extra: BTreeSet<String>,
    /// Records with at least one such path.
    pub extra_records: u64,
    record_extra: BTreeSet<String>,
}

impl Counters {
    /// Counts the late and extra paths of the record just walked, once per record.
    pub(crate) fn end_record(&mut self) {
        for path in std::mem::take(&mut self.record_late) {
            *self.late.entry(path).or_default() += 1;
        }
        let extra = std::mem::take(&mut self.record_extra);
        // The recorder's member of a message without fields is no field of the type.
        let mut extra = extra
            .into_iter()
            .filter(|p| p.rsplit('.').next() != Some(EMPTY_MESSAGE_PLACEHOLDER))
            .peekable();
        if extra.peek().is_some() {
            self.extra_records += 1;
            self.extra.extend(extra);
        }
    }
}

/// The builders of one table.
pub(crate) struct TableState {
    /// `row` of the main table, `parent_row` of a child table.
    row: UInt64Builder,
    t_ns: Int64Builder,
    stamp_ns: Option<Int64Builder>,
    idx: Option<UInt32Builder>,
    parent_idx: Option<UInt32Builder>,
    first_col: &'static str,
    pub cols: Vec<ColState>,
    generation: u64,
    /// Rows appended since the last batch.
    pending: usize,
    /// A batch of this table was handed out.
    pub emitted: bool,
}

impl TableState {
    pub(crate) fn new(plan: &TablePlan) -> Self {
        let main = plan.level == 0;
        TableState {
            row: UInt64Builder::new(),
            t_ns: Int64Builder::new(),
            stamp_ns: main.then(Int64Builder::new),
            idx: (!main).then(UInt32Builder::new),
            parent_idx: (plan.level >= 2).then(UInt32Builder::new),
            first_col: if main { "row" } else { "parent_row" },
            cols: plan.cols.iter().map(ColState::new).collect(),
            generation: 0,
            pending: 0,
            emitted: false,
        }
    }

    pub(crate) fn pending(&self) -> usize {
        self.pending
    }

    /// Estimated bytes of the rows not yet handed out.
    pub(crate) fn bytes(&self) -> usize {
        self.pending * 28 + self.cols.iter().map(ColState::bytes).sum::<usize>()
    }

    fn begin_row(&mut self, ctx: &RowCtx) {
        self.generation += 1;
        self.pending += 1;
        self.row.append_value(ctx.main_row);
        self.t_ns.append_value(ctx.t_ns);
        if let Some(b) = &mut self.stamp_ns {
            b.append_option(ctx.stamp_ns);
        }
        if let Some(b) = &mut self.idx {
            b.append_value(ctx.idx);
        }
        if let Some(b) = &mut self.parent_idx {
            b.append_value(ctx.parent_idx.unwrap_or(0));
        }
    }

    /// Nulls for the columns the record did not have.
    fn end_row(&mut self) {
        let generation = self.generation;
        for col in &mut self.cols {
            if !col.is_filled(generation) {
                col.push_null(generation);
            }
        }
    }

    /// The rows appended since the last call as a batch, `None` when there are none.
    pub(crate) fn take_batch(&mut self, plan: &TablePlan) -> Option<RecordBatch> {
        if self.pending == 0 {
            return None;
        }
        Some(self.build(plan))
    }

    /// Like `take_batch`, but an empty batch when nothing was appended.
    pub(crate) fn take_batch_or_empty(&mut self, plan: &TablePlan) -> RecordBatch {
        self.build(plan)
    }

    fn build(&mut self, plan: &TablePlan) -> RecordBatch {
        self.pending = 0;
        self.emitted = true;
        let mut columns: Vec<(String, ArrayRef, bool)> = Vec::new();
        columns.push((
            self.first_col.to_string(),
            Arc::new(self.row.finish()),
            false,
        ));
        columns.push(("t_ns".to_string(), Arc::new(self.t_ns.finish()), false));
        if let Some(b) = &mut self.stamp_ns {
            columns.push(("stamp_ns".to_string(), Arc::new(b.finish()), true));
        }
        if let Some(b) = &mut self.idx {
            columns.push(("idx".to_string(), Arc::new(b.finish()), false));
        }
        if let Some(b) = &mut self.parent_idx {
            columns.push(("parent_idx".to_string(), Arc::new(b.finish()), false));
        }
        for (spec, state) in plan.cols.iter().zip(&mut self.cols) {
            columns.push((spec.name.clone(), state.finish(), true));
        }
        RecordBatch::try_from_iter_with_nullable(columns)
            .unwrap_or_else(|e| unreachable!("columns of one table have one length: {e}"))
    }
}

/// Appends one row to table `ti` from the fields of a message; message arrays inside it append
/// their elements to the child tables.
pub(crate) fn fill_row(
    plan: &Plan,
    state: &mut [TableState],
    ti: usize,
    fields: &[(String, Value)],
    ctx: &RowCtx,
    counters: &mut Counters,
    path: &mut String,
) {
    state[ti].begin_row(ctx);
    visit_map(
        plan,
        state,
        ti,
        &plan.tables[ti].tree,
        fields,
        ctx,
        counters,
        path,
    );
    state[ti].end_row();
}

#[allow(clippy::too_many_arguments)]
fn visit_map(
    plan: &Plan,
    state: &mut [TableState],
    ti: usize,
    tree: &Tree,
    fields: &[(String, Value)],
    ctx: &RowCtx,
    counters: &mut Counters,
    path: &mut String,
) {
    for (name, value) in fields {
        match tree.children.get(name.as_str()) {
            Some(node) => visit_value(plan, state, ti, node, name, value, ctx, counters, path),
            None => {
                let out = if plan.infer {
                    &mut counters.record_late
                } else {
                    &mut counters.record_extra
                };
                let mark = path.len();
                path.push_str(name);
                collect_late(path, value, out);
                path.truncate(mark);
            }
        }
    }
}

fn is_empty_list(v: &Value) -> bool {
    match v {
        Value::List(l) => l.is_empty(),
        Value::NumList(l) => l.is_empty(),
        Value::BoolList(l) => l.is_empty(),
        Value::Bytes(l) => l.is_empty(),
        _ => false,
    }
}

#[allow(clippy::too_many_arguments)]
fn visit_value(
    plan: &Plan,
    state: &mut [TableState],
    ti: usize,
    node: &Node,
    name: &str,
    value: &Value,
    ctx: &RowCtx,
    counters: &mut Counters,
    path: &mut String,
) {
    let mark = path.len();
    if node.unstored {
        // Elements of a message array below the second level.
        if matches!(value, Value::List(items) if items.iter().any(|i| matches!(i, Value::Map(_)))) {
            path.push_str(name);
            collect_late(path, value, &mut counters.record_late);
            path.truncate(mark);
        }
        return;
    }
    match value {
        Value::Null => {}
        Value::Map(inner) => match &node.sub {
            Some(sub) => {
                path.push_str(name);
                path.push('.');
                visit_map(plan, state, ti, sub, inner, ctx, counters, path);
                path.truncate(mark);
            }
            None => counters.did_not_fit += 1,
        },
        Value::List(items)
            if node.array.is_some()
                && (items.is_empty() || items.iter().any(|i| matches!(i, Value::Map(_)))) =>
        {
            let child = node.array.unwrap_or_default();
            path.push_str(name);
            path.push_str("[].");
            for (i, item) in items.iter().enumerate() {
                let Value::Map(inner) = item else {
                    counters.did_not_fit += 1;
                    continue;
                };
                let idx = u32::try_from(i).unwrap_or(u32::MAX);
                let child_ctx = RowCtx {
                    main_row: ctx.main_row,
                    t_ns: ctx.t_ns,
                    stamp_ns: None,
                    idx,
                    parent_idx: (plan.tables[child].level >= 2).then_some(ctx.idx),
                };
                fill_row(plan, state, child, inner, &child_ctx, counters, path);
            }
            path.truncate(mark);
        }
        _ if node.array.is_some() && node.col.is_none() && is_empty_list(value) => {}
        _ => match node.col {
            Some(c) => {
                let generation = state[ti].generation;
                if state[ti].cols[c].is_filled(generation) {
                    return;
                }
                if !state[ti].cols[c].push(value, generation) {
                    counters.did_not_fit += 1;
                }
            }
            None => counters.did_not_fit += 1,
        },
    }
}

/// The leaf paths of a value the schema does not know, in the observed paths syntax.
fn collect_late(path: &mut String, value: &Value, out: &mut BTreeSet<String>) {
    match value {
        Value::Map(inner) => {
            for (name, v) in inner {
                let mark = path.len();
                path.push('.');
                path.push_str(name);
                collect_late(path, v, out);
                path.truncate(mark);
            }
        }
        Value::List(items) if items.iter().any(|i| matches!(i, Value::Map(_))) => {
            for item in items {
                if let Value::Map(inner) = item {
                    let mark = path.len();
                    path.push_str("[]");
                    for (name, v) in inner {
                        let inner_mark = path.len();
                        path.push('.');
                        path.push_str(name);
                        collect_late(path, v, out);
                        path.truncate(inner_mark);
                    }
                    path.truncate(mark);
                }
            }
        }
        _ => {
            out.insert(path.clone());
        }
    }
}
