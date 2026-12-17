//! Summary (M3.5): statistics per field and the time spent in each state. See
//! docs/query/summary.md.

use std::collections::HashMap;
use std::sync::Arc;

use arrow::array::{Array, ArrayRef, Float64Array, StringArray};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use rde_model::{Aggregate, ColumnType, FieldRef, Interval, QueryRequest};

use crate::bins::Stats;
use crate::events::time_in_states;
use crate::fields::{ResolvedField, resolve};
use crate::frame::Source;
use crate::points::{check_number, column, int64, numbers};
use crate::run::{effective_window, kind_name};
use crate::session::Ctx;
use crate::table::result_metadata;
use crate::{QueryError, intervals, meta};

/// The `stat` of the rows with the time in a state.
const TIME_IN_STATE: &str = "time_in_state";

/// The rows of the result, one field after the other.
#[derive(Default)]
struct Rows {
    field: Vec<String>,
    stat: Vec<&'static str>,
    value: Vec<Option<f64>>,
    label: Vec<String>,
}

impl Rows {
    fn push(&mut self, field: &str, stat: &'static str, value: Option<f64>, label: String) {
        self.field.push(field.to_string());
        self.stat.push(stat);
        // A sum can leave the range of a float.
        self.value.push(value.filter(|v| v.is_finite()));
        self.label.push(label);
    }
}

/// The statistics of each Y field of `req` with the keep set `keep` (None: no Only/Exclude
/// condition).
pub(crate) fn summary(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    let window = effective_window(req)?;
    let keep = match keep {
        Some(k) => intervals::clip(&intervals::normalize(k.to_vec()), window),
        None => intervals::normalize(vec![window]),
    };
    if req.view.encodings.split.is_some() {
        return Err(QueryError::InvalidRequest("summary_takes_no_split".into()));
    }
    let mut rows = Rows::default();
    let mut missing: Vec<&str> = Vec::new();
    let (mut in_window, mut after_conditions) = (0u64, 0u64);
    for y in &req.view.encodings.y {
        if y.field == FieldRef::TIME {
            return Err(QueryError::InvalidRequest("time_has_no_statistics".into()));
        }
        let rf = match resolve(ctx, &y.field) {
            Ok(rf) => rf,
            // A saved workspace opens on sessions without some of its topics too.
            Err(QueryError::UnknownEntry(_) | QueryError::UnknownField(_)) => {
                if !missing.contains(&y.field.as_str()) {
                    missing.push(&y.field);
                }
                continue;
            }
            Err(e) => return Err(e),
        };
        let aggregates = match y.aggregate {
            Some(a) => vec![a],
            None => default_aggregates(rf.ty),
        };
        let mut read = read_stats(ctx, &rf, &aggregates, window, &keep)?;
        in_window += read.rows;
        after_conditions += read.kept;
        for a in aggregates {
            let value =
                (a == Aggregate::Count || read.stats.count > 0).then(|| read.stats.aggregate(a));
            rows.push(&rf.field, stat_name(a), value, String::new());
        }
        // The elements of a child table have no time of their own: no state follows another.
        let is_state = matches!(rf.ty, ColumnType::Enum | ColumnType::Bool);
        if y.aggregate.is_none() && is_state && !rf.child {
            for (label, ns) in time_in_states(ctx, &rf, window, &keep)?.into_values() {
                rows.push(&rf.field, TIME_IN_STATE, Some(ns as f64 / 1e9), label);
            }
        }
    }
    let metadata = result_metadata(
        &kind_name(req.view.kind),
        "",
        in_window,
        after_conditions,
        &[(meta::MISSING_FIELDS, missing.join(","))],
    );
    batch(rows, metadata)
}

/// The statistics of a field without an aggregate.
fn default_aggregates(ty: ColumnType) -> Vec<Aggregate> {
    match ty {
        ColumnType::Float | ColumnType::Int | ColumnType::UInt => vec![
            Aggregate::Min,
            Aggregate::Max,
            Aggregate::Mean,
            Aggregate::Count,
        ],
        _ => vec![Aggregate::Count],
    }
}

/// The text of an aggregate as in JSON.
fn stat_name(a: Aggregate) -> &'static str {
    match a {
        Aggregate::Mean => "mean",
        Aggregate::Min => "min",
        Aggregate::Max => "max",
        Aggregate::Count => "count",
        Aggregate::Median => "median",
        Aggregate::Sum => "sum",
        Aggregate::First => "first",
        Aggregate::Last => "last",
    }
}

/// The values of a field in the kept time.
struct Read {
    stats: Stats,
    /// Rows in the window.
    rows: u64,
    /// Rows in the window that the conditions leave.
    kept: u64,
}

/// Reads `rf` over the window by receive time. Only numbers (with enums and bools) have other
/// aggregates than a count.
fn read_stats(
    ctx: &Ctx,
    rf: &ResolvedField,
    aggregates: &[Aggregate],
    window: Interval,
    keep: &[Interval],
) -> Result<Read, QueryError> {
    if aggregates.iter().any(|a| *a != Aggregate::Count) {
        check_number(rf)?;
    }
    let is_number = check_number(rf).is_ok();
    let source = Source::of(&[rf], false)?;
    let t = source.time(rf, false)?;
    let [k1, k2] = source.order_keys();
    let sql = format!(
        "SELECT {t} AS \"t_ns\", {} AS \"v\" FROM {} WHERE {t} >= {} AND {t} < {} \
         ORDER BY {t}, {k1}, {k2}",
        source.column(rf),
        source.from_sql,
        window.t0_ns,
        window.t1_ns
    );
    let median = aggregates.contains(&Aggregate::Median);
    let mut read = Read {
        stats: Stats::new(),
        rows: 0,
        kept: 0,
    };
    // Batch by batch: a child table can have many rows, and only a median needs its values again.
    let mut stmt = ctx.conn.prepare(&sql)?;
    for rows in stmt.query_arrow([])? {
        let n = rows.num_rows();
        let times = int64(&rows, "t_ns")?;
        let values: Vec<Option<f64>> = if is_number {
            numbers(&rows, "v")?
        } else {
            let values = column(&rows, "v")?;
            (0..n).map(|i| values.is_valid(i).then_some(1.0)).collect()
        };
        read.rows += n as u64;
        for (i, value) in values.into_iter().enumerate() {
            if !intervals::contains(keep, times.value(i)) {
                continue;
            }
            read.kept += 1;
            if let Some(value) = value {
                read.stats.add(value, median);
            }
        }
    }
    Ok(read)
}

fn batch(rows: Rows, metadata: HashMap<String, String>) -> Result<RecordBatch, QueryError> {
    let columns: Vec<ArrayRef> = vec![
        Arc::new(StringArray::from(rows.field)),
        Arc::new(StringArray::from(rows.stat)),
        Arc::new(Float64Array::from(rows.value)),
        Arc::new(StringArray::from(rows.label)),
    ];
    let schema = Schema::new(vec![
        Field::new("field", DataType::Utf8, false),
        Field::new("stat", DataType::Utf8, false),
        Field::new("value", DataType::Float64, true),
        Field::new("label", DataType::Utf8, false),
    ])
    .with_metadata(metadata);
    Ok(RecordBatch::try_new(Arc::new(schema), columns)?)
}
