//! The Events view kind, computed from the topics (not from `events.parquet`): one lane per Y
//! field with state bands or change markers.

use std::collections::BTreeMap;
use std::sync::Arc;

use arrow::array::{ArrayRef, AsArray, Int64Builder, StringArray, StringBuilder};
use arrow::datatypes::{DataType, Field, Int64Type, Schema};
use arrow::record_batch::RecordBatch;
use duckdb::types::Value;
use rde_model::{ColumnType, FieldRef, Interval, QueryRequest};
use rde_schema::Role;

use crate::QueryError;
use crate::fields::{ResolvedField, resolve};
use crate::result::result_metadata;
use crate::run::effective_window;
use crate::session::{Ctx, ident};
use crate::{hold, intervals, meta};

/// What a lane shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LaneKind {
    /// Bands, one per run of equal values (Enum, Bool, Text, role State).
    State,
    /// Markers at every change, `+<delta>` or `reset` (role Counter).
    Counter,
    /// Markers at every change, the value as label (other numbers).
    Change,
}

/// A sample value: integers (Bool as 0 and 1, Enum), floats or text.
#[derive(Debug, Clone, PartialEq)]
enum Key {
    I(i64),
    F(f64),
    S(String),
}

impl Key {
    fn of(v: Value) -> Option<Key> {
        Some(match v {
            Value::Boolean(b) => Key::I(i64::from(b)),
            Value::TinyInt(x) => Key::I(i64::from(x)),
            Value::SmallInt(x) => Key::I(i64::from(x)),
            Value::Int(x) => Key::I(i64::from(x)),
            Value::BigInt(x) => Key::I(x),
            Value::UTinyInt(x) => Key::I(i64::from(x)),
            Value::USmallInt(x) => Key::I(i64::from(x)),
            Value::UInt(x) => Key::I(i64::from(x)),
            Value::UBigInt(x) => match i64::try_from(x) {
                Ok(i) => Key::I(i),
                Err(_) => Key::F(x as f64),
            },
            Value::Float(x) if x.is_finite() => Key::F(f64::from(x)),
            Value::Double(x) if x.is_finite() => Key::F(x),
            Value::Text(s) => Key::S(s),
            _ => return None,
        })
    }

    /// The value as text: integers and floats in their shortest form.
    fn text(&self) -> String {
        match self {
            Key::I(i) => i.to_string(),
            Key::F(f) => f.to_string(),
            Key::S(s) => s.clone(),
        }
    }
}

/// One output row of a lane.
struct EventOut {
    t0: i64,
    t1: i64,
    label: String,
    value: Option<i64>,
}

/// The lane kind of a field: a Counter role wins over the type.
fn lane_kind(rf: &ResolvedField) -> Result<LaneKind, QueryError> {
    if rf.info.role == Some(Role::Counter) {
        return Ok(LaneKind::Counter);
    }
    match rf.ty {
        ColumnType::Enum | ColumnType::Bool | ColumnType::Text => Ok(LaneKind::State),
        _ if rf.info.role == Some(Role::State) => Ok(LaneKind::State),
        ColumnType::Int | ColumnType::UInt | ColumnType::Float => Ok(LaneKind::Change),
        ColumnType::FloatList | ColumnType::IntList | ColumnType::TextList => {
            Err(QueryError::InvalidRequest(format!(
                "{} is a list (an element needs an index, [i])",
                rf.field
            )))
        }
    }
}

/// The samples of a field from the last one with a value before the window to the first one at
/// or after its end, ordered by receive time and file order. A sample without a value (null, a
/// non finite float, a Counter value that is no integer) stays in the list as None: it ends the
/// validity of the sample before it. A Counter value is an integer (floats truncated, as the
/// events.parquet extractor of M1.11 reads them).
fn samples(
    ctx: &Ctx,
    rf: &ResolvedField,
    kind: LaneKind,
    window: Interval,
) -> Result<(Vec<i64>, Vec<Option<Key>>), QueryError> {
    let col = format!("m.{}", rf.column_sql);
    let value = match (kind, rf.ty) {
        (LaneKind::Counter, ColumnType::Float) => format!("TRY_CAST(trunc({col}) AS BIGINT)"),
        (LaneKind::Counter, _) => format!("TRY_CAST({col} AS BIGINT)"),
        (_, ColumnType::Bool) => format!("CAST({col} AS BIGINT)"),
        _ => col.clone(),
    };
    let sql = format!(
        "WITH s AS (SELECT m.\"t_ns\" AS t, m.\"row\" AS r, {value} AS v FROM {} AS m) \
         SELECT t, v FROM s \
         WHERE t >= coalesce((SELECT max(t) FROM s WHERE t < {w0} AND v IS NOT NULL), {w0}) \
         AND t <= coalesce((SELECT min(t) FROM s WHERE t >= {w1}), {w1}) \
         ORDER BY t, r",
        ident(&rf.entry),
        w0 = window.t0_ns,
        w1 = window.t1_ns,
    );
    let mut stmt = ctx.prepare(&sql)?;
    let mut times = Vec::new();
    let mut keys = Vec::new();
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        times.push(row.get::<_, i64>(0)?);
        keys.push(Key::of(row.get(1)?));
    }
    Ok((times, keys))
}

/// The sorted distinct texts of a Text field over the session (the band value is the index).
fn distinct_texts(ctx: &Ctx, rf: &ResolvedField) -> Result<Vec<String>, QueryError> {
    let sql = format!(
        "SELECT DISTINCT CAST({} AS VARCHAR) FROM {} WHERE {} IS NOT NULL",
        rf.column_sql,
        ident(&rf.entry),
        rf.column_sql
    );
    let mut stmt = ctx.prepare(&sql)?;
    let mut out: Vec<String> = stmt
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    out.sort();
    Ok(out)
}

/// Label and value of a band.
fn band_label(rf: &ResolvedField, key: &Key, texts: &[String]) -> (String, Option<i64>) {
    match key {
        Key::I(i) => {
            let label = if rf.ty == ColumnType::Bool {
                (*i != 0).to_string()
            } else {
                rf.info
                    .enum_labels
                    .iter()
                    .flatten()
                    .find(|(v, _)| v == i)
                    .map_or_else(|| i.to_string(), |(_, l)| l.clone())
            };
            (label, Some(*i))
        }
        Key::F(_) => (key.text(), None),
        Key::S(s) => (
            s.clone(),
            texts
                .binary_search(s)
                .ok()
                .and_then(|i| i64::try_from(i).ok()),
        ),
    }
}

/// Bands of a state lane: one per run of equal values whose samples hold without a break, from
/// the run's first sample to the end of its last sample (`hold::sample_ends`), cut to `keep`. A
/// sample without a value ends the run and starts none.
fn bands(
    ctx: &Ctx,
    rf: &ResolvedField,
    times: &[i64],
    keys: &[Option<Key>],
    keep: &[Interval],
) -> Result<Vec<EventOut>, QueryError> {
    let texts = if rf.ty == ColumnType::Text {
        distinct_texts(ctx, rf)?
    } else {
        Vec::new()
    };
    let ends = hold::sample_ends(times, &rf.timing, hold::session_end_ns(ctx.schema));
    // Runs as (value, start, end); `open` while the last sample had a value.
    let mut runs: Vec<(&Key, i64, i64)> = Vec::new();
    let mut open = false;
    for ((&t, &end), key) in times.iter().zip(&ends).zip(keys) {
        let Some(key) = key else {
            open = false;
            continue;
        };
        match runs.last_mut() {
            Some((k, _, e)) if open && *k == key && *e >= t => *e = end,
            _ => runs.push((key, t, end)),
        }
        open = true;
    }
    let mut out = Vec::new();
    for (key, t0_ns, t1_ns) in runs {
        let (label, value) = band_label(rf, key, &texts);
        // From the first interval that ends after the run starts: a long list is not read again
        // for every run.
        let first = keep.partition_point(|k| k.t1_ns <= t0_ns);
        for part in intervals::intersect(&[Interval { t0_ns, t1_ns }], &keep[first..]) {
            out.push(EventOut {
                t0: part.t0_ns,
                t1: part.t1_ns,
                label: label.clone(),
                value,
            });
        }
    }
    Ok(out)
}

/// The time in ns an Enum or Bool field of a main table spends in each state within `keep` (a
/// normalized list inside `window`), by value with the label: the lengths of its bands.
pub(crate) fn time_in_states(
    ctx: &Ctx,
    rf: &ResolvedField,
    window: Interval,
    keep: &[Interval],
) -> Result<BTreeMap<i64, (String, i64)>, QueryError> {
    let (times, keys) = samples(ctx, rf, LaneKind::State, window)?;
    let mut out: BTreeMap<i64, (String, i64)> = BTreeMap::new();
    for band in bands(ctx, rf, &times, &keys, keep)? {
        if let Some(value) = band.value {
            out.entry(value).or_insert((band.label, 0)).1 += band.t1 - band.t0;
        }
    }
    Ok(out)
}

/// Markers of a counter or change lane at every change against the last sample with a value
/// (the first one is the baseline; samples without a value are skipped), kept when their time
/// is in `keep`.
fn markers(
    kind: LaneKind,
    times: &[i64],
    keys: &[Option<Key>],
    keep: &[Interval],
) -> Vec<EventOut> {
    let mut out = Vec::new();
    let mut last: Option<&Key> = None;
    for (&t, key) in times.iter().zip(keys) {
        let Some(key) = key else { continue };
        let Some(prev) = last.replace(key) else {
            continue;
        };
        if prev == key || !intervals::contains(keep, t) {
            continue;
        }
        let (label, value) = match (kind, prev, key) {
            (LaneKind::Counter, Key::I(p), Key::I(v)) => {
                let label = if v < p {
                    "reset".to_string()
                } else {
                    format!("+{}", v.saturating_sub(*p))
                };
                (label, Some(*v))
            }
            (_, _, Key::I(v)) => (v.to_string(), Some(*v)),
            _ => (key.text(), None),
        };
        out.push(EventOut {
            t0: t,
            t1: t,
            label,
            value,
        });
    }
    out
}

/// The tooltip texts of `field` at the event times `at`: the value of its last sample at or
/// before the time when that sample is within its topic's hold, else null (also when that sample
/// has no value). Numbers in their shortest form without the unit, enum values as labels.
fn tooltip_column(
    ctx: &Ctx,
    field: &str,
    window: Interval,
    at: &[i64],
) -> Result<StringArray, QueryError> {
    let rf = resolve(ctx, field)?;
    if rf.child {
        return Err(QueryError::Unsupported(format!(
            "{field}: tooltip of child table fields"
        )));
    }
    // Refuses lists; every other type is read as a state, its value as it is.
    lane_kind(&rf)?;
    let (times, keys) = samples(ctx, &rf, LaneKind::State, window)?;
    let hold = hold::hold_ns(&rf.timing);
    Ok(at
        .iter()
        .map(|&t| {
            let i = times.partition_point(|&s| s <= t).checked_sub(1)?;
            if hold.is_some_and(|h| t - times[i] > h) {
                return None;
            }
            keys[i].as_ref().map(|key| band_label(&rf, key, &[]).0)
        })
        .collect())
}

/// `batch` (Events rows) with one nullable Utf8 column `tooltip:<field>` per Tooltip field.
fn with_tooltips(
    ctx: &Ctx,
    req: &QueryRequest,
    window: Interval,
    batch: RecordBatch,
) -> Result<RecordBatch, QueryError> {
    let mut names: Vec<&str> = Vec::new();
    for tip in &req.view.encodings.tooltip {
        if tip.field != FieldRef::TIME && !names.contains(&tip.field.as_str()) {
            names.push(&tip.field);
        }
    }
    if names.is_empty() {
        return Ok(batch);
    }
    let at: Vec<i64> = batch
        .column(batch.schema().index_of("t0_ns")?)
        .as_primitive::<Int64Type>()
        .values()
        .to_vec();
    let mut fields: Vec<Arc<Field>> = batch.schema().fields().iter().cloned().collect();
    let mut columns: Vec<ArrayRef> = batch.columns().to_vec();
    for name in names {
        fields.push(Arc::new(Field::new(
            format!("tooltip:{name}"),
            DataType::Utf8,
            true,
        )));
        columns.push(Arc::new(tooltip_column(ctx, name, window, &at)?));
    }
    let schema = Schema::new(fields).with_metadata(batch.schema().metadata().clone());
    Ok(RecordBatch::try_new(Arc::new(schema), columns)?)
}

/// The Events of `req` with the keep set `keep` (None: no Only/Exclude condition): columns
/// `lane, t0_ns, t1_ns, label, value` and one per Tooltip field (`tooltip_column`), lanes in Y
/// order, rows by time within a lane. A marker
/// lane keeps its first `opts.max_table_rows` markers; `rde.truncated` says whether a lane was
/// cut and `rde.total_rows` counts the rows before the cut.
pub(crate) fn events(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    let cap = usize::try_from(ctx.opts.max_table_rows).unwrap_or(usize::MAX);
    events_rows(ctx, req, keep, Some(cap))
}

/// [`events`] with the marker lane cap `cap` (None: no cap, for the export of M2.6).
pub(crate) fn events_rows(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
    cap: Option<usize>,
) -> Result<RecordBatch, QueryError> {
    let window = effective_window(req)?;
    let keep: Vec<Interval> = match keep {
        Some(k) => intervals::clip(&intervals::normalize(k.to_vec()), window),
        None => vec![window],
    };
    let mut lane = StringBuilder::new();
    let mut t0 = Int64Builder::new();
    let mut t1 = Int64Builder::new();
    let mut label = StringBuilder::new();
    let mut value = Int64Builder::new();
    let mut rows_in_window = 0u64;
    let mut rows_after_conditions = 0u64;
    let mut total = 0u64;
    let mut truncated = false;
    let mut seen: Vec<&str> = Vec::new();
    for y in &req.view.encodings.y {
        if y.field == FieldRef::TIME || seen.contains(&y.field.as_str()) {
            continue;
        }
        seen.push(&y.field);
        let rf = resolve(ctx, &y.field)?;
        if rf.child {
            // A child table field has many values per message, so it has no single lane. The events of
            // its elements come from events.parquet (M3.25).
            return Err(QueryError::Unsupported(format!(
                "{}: events of child table fields",
                rf.field
            )));
        }
        let kind = lane_kind(&rf)?;
        let (times, keys) = samples(ctx, &rf, kind, window)?;
        let in_window = |t: &i64| *t >= window.t0_ns && *t < window.t1_ns;
        rows_in_window += times.iter().filter(|t| in_window(t)).count() as u64;
        rows_after_conditions += times
            .iter()
            .filter(|&&t| intervals::contains(&keep, t))
            .count() as u64;
        let mut out = match kind {
            LaneKind::State => bands(ctx, &rf, &times, &keys, &keep)?,
            LaneKind::Counter | LaneKind::Change => markers(kind, &times, &keys, &keep),
        };
        total += out.len() as u64;
        if let Some(cap) = cap
            && kind != LaneKind::State
            && out.len() > cap
        {
            out.truncate(cap);
            truncated = true;
        }
        for e in out {
            lane.append_value(&rf.field);
            t0.append_value(e.t0);
            t1.append_value(e.t1);
            label.append_value(&e.label);
            value.append_option(e.value);
        }
    }
    let batch = events_batch(
        lane,
        t0,
        t1,
        label,
        value,
        result_metadata(
            "events",
            "",
            rows_in_window,
            rows_after_conditions,
            &[
                (meta::TRUNCATED, truncated.to_string()),
                (meta::TOTAL_ROWS, total.to_string()),
            ],
        ),
    )?;
    with_tooltips(ctx, req, window, batch)
}

/// A batch of the Events layout: `lane` Utf8, `t0_ns` Int64, `t1_ns` Int64, `label` Utf8,
/// `value` Int64 (nullable).
pub(crate) fn events_batch(
    mut lane: StringBuilder,
    mut t0: Int64Builder,
    mut t1: Int64Builder,
    mut label: StringBuilder,
    mut value: Int64Builder,
    metadata: std::collections::HashMap<String, String>,
) -> Result<RecordBatch, QueryError> {
    let schema = Schema::new(vec![
        Field::new("lane", DataType::Utf8, false),
        Field::new("t0_ns", DataType::Int64, false),
        Field::new("t1_ns", DataType::Int64, false),
        Field::new("label", DataType::Utf8, false),
        Field::new("value", DataType::Int64, true),
    ])
    .with_metadata(metadata);
    let columns: Vec<ArrayRef> = vec![
        Arc::new(lane.finish()),
        Arc::new(t0.finish()),
        Arc::new(t1.finish()),
        Arc::new(label.finish()),
        Arc::new(value.finish()),
    ];
    Ok(RecordBatch::try_new(Arc::new(schema), columns)?)
}
