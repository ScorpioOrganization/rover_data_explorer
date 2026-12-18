//! Conditions with sample and hold (decision 0014).
//!
//! A condition is evaluated over the whole session on the receive times of its topic: each
//! sample is valid from its time to its end of validity (`hold::sample_ends`), the matching
//! samples give the intervals, `min_duration_s` drops short ones, and only then the result is
//! clipped to the window. The values are read in time order and compared in Rust.

use std::cmp::Ordering;
use std::collections::HashMap;

use rde_model::{
    ColumnType, CondExpr, CondMode, CondOp, Condition, ConditionError, ConditionResult, FieldRef,
    HIGHLIGHT_ID, Interval, KEEP_ID,
};
use serde_json::Value;

use crate::QueryError;
use crate::fields::{ResolvedField, resolve};
use crate::session::{Ctx, ident};
use crate::{area, hold, intervals};

/// One value of a sample or of a condition target. Integers of every width fit in i128.
#[derive(Debug, Clone, PartialEq)]
enum Scalar {
    Int(i128),
    Float(f64),
    Bool(bool),
    Text(String),
}

impl Scalar {
    /// The order of two values of the same kind; numbers of both kinds compare as numbers.
    /// None for a NaN and for values of different kinds.
    fn cmp_to(&self, other: &Scalar) -> Option<Ordering> {
        match (self, other) {
            (Scalar::Int(a), Scalar::Int(b)) => Some(a.cmp(b)),
            (Scalar::Int(a), Scalar::Float(b)) => cmp_int_float(*a, *b),
            (Scalar::Float(a), Scalar::Int(b)) => cmp_int_float(*b, *a).map(Ordering::reverse),
            (Scalar::Float(a), Scalar::Float(b)) => a.partial_cmp(b),
            (Scalar::Bool(a), Scalar::Bool(b)) => Some(a.cmp(b)),
            (Scalar::Text(a), Scalar::Text(b)) => Some(a.cmp(b)),
            _ => None,
        }
    }
}

/// The exact order of an integer and a float (an integer above 2^53 has no f64 of its own); None
/// for a NaN. The integers are 64 bit wide, so the saturating cast of a huge float is right.
fn cmp_int_float(i: i128, f: f64) -> Option<Ordering> {
    if f.is_nan() {
        return None;
    }
    let whole = f.trunc();
    // Equal whole parts: the sign of the fraction decides.
    Some(
        i.cmp(&(whole as i128))
            .then_with(|| whole.partial_cmp(&f).unwrap_or(Ordering::Equal)),
    )
}

/// Most conditions whose intervals a session keeps; the oldest is dropped first.
const CACHE_ENTRIES: usize = 64;

/// The whole session intervals of conditions already evaluated (M3.28), keyed by the condition's
/// expression and minimum duration (not its id, mode or enabled flag). They do not depend on the
/// window and the session's files do not change while it is open (a new ingest opens a new
/// `SessionQuery`), so an entry never goes stale. A condition that fails is not kept.
#[derive(Debug, Default)]
pub(crate) struct ConditionCache {
    entries: std::sync::Mutex<std::collections::VecDeque<(String, Vec<Interval>)>>,
}

impl ConditionCache {
    /// The key of `cond`: its expression and minimum duration as JSON.
    fn key(cond: &Condition) -> String {
        serde_json::json!([cond.expr, cond.min_duration_s]).to_string()
    }

    fn get(&self, key: &str) -> Option<Vec<Interval>> {
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
    }

    fn put(&self, key: String, intervals: &[Interval]) {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if entries.iter().any(|(k, _)| *k == key) {
            return;
        }
        if entries.len() >= CACHE_ENTRIES {
            entries.pop_front();
        }
        entries.push_back((key, intervals.to_vec()));
    }
}

/// The samples of a field in time order: receive times and the non null values of each sample
/// (one or none for a main table field, those of its child rows for a child table field).
struct Samples {
    times: Vec<i64>,
    values: Vec<Vec<Scalar>>,
}

fn bad_value(field: &str, reason: impl Into<String>) -> QueryError {
    QueryError::BadValue {
        field: field.to_string(),
        reason: reason.into(),
    }
}

/// `s` seconds in ns.
fn secs_to_ns(s: f64) -> i64 {
    (s * 1e9).round() as i64
}

/// A JSON number as a scalar: an integer stays exact, anything else is a float.
fn number(v: &Value) -> Option<Scalar> {
    if let Some(i) = v.as_i64() {
        Some(Scalar::Int(i128::from(i)))
    } else if let Some(u) = v.as_u64() {
        Some(Scalar::Int(i128::from(u)))
    } else {
        v.as_f64().map(Scalar::Float)
    }
}

/// One target value for a field of type `rf.ty`: enum label or integer, number, bool or text.
fn target(rf: &ResolvedField, v: &Value) -> Result<Scalar, QueryError> {
    let wrong = || {
        bad_value(
            &rf.field,
            format!("{v} does not fit a field of type {:?}", rf.ty),
        )
    };
    match rf.ty {
        ColumnType::Enum => match v {
            Value::String(label) => rf
                .info
                .enum_labels
                .iter()
                .flatten()
                .find(|(_, l)| l == label)
                .map(|(n, _)| Scalar::Int(i128::from(*n)))
                .ok_or_else(|| QueryError::UnknownEnumLabel {
                    field: rf.field.clone(),
                    label: label.clone(),
                }),
            Value::Number(_) => match number(v) {
                Some(s @ Scalar::Int(_)) => Ok(s),
                _ => Err(wrong()),
            },
            _ => Err(wrong()),
        },
        ColumnType::Int | ColumnType::UInt | ColumnType::Float => number(v).ok_or_else(wrong),
        ColumnType::Bool => v.as_bool().map(Scalar::Bool).ok_or_else(wrong),
        ColumnType::Text => v
            .as_str()
            .map(|s| Scalar::Text(s.to_string()))
            .ok_or_else(wrong),
        ColumnType::FloatList | ColumnType::IntList | ColumnType::TextList => Err(bad_value(
            &rf.field,
            "a list field is not compared; use one element ([i])",
        )),
    }
}

/// The targets of a comparison: one value, or the elements of a JSON array for `in`.
fn targets(rf: &ResolvedField, op: CondOp, v: &Value) -> Result<Vec<Scalar>, QueryError> {
    if op == CondOp::In {
        let items = v
            .as_array()
            .ok_or_else(|| bad_value(&rf.field, "in takes a JSON array"))?;
        return items.iter().map(|item| target(rf, item)).collect();
    }
    if rf.ty == ColumnType::Bool && !matches!(op, CondOp::Eq | CondOp::Ne) {
        return Err(bad_value(
            &rf.field,
            "a bool field takes only ==, != and in",
        ));
    }
    Ok(vec![target(rf, v)?])
}

/// Whether `value op targets` holds; a NaN matches nothing (as null).
fn matches(value: &Scalar, op: CondOp, targets: &[Scalar]) -> bool {
    let ord = |t: &Scalar| value.cmp_to(t);
    match op {
        CondOp::In => targets.iter().any(|t| ord(t) == Some(Ordering::Equal)),
        _ => match targets.first().and_then(ord) {
            None => false,
            Some(o) => match op {
                CondOp::Eq => o == Ordering::Equal,
                CondOp::Ne => o != Ordering::Equal,
                CondOp::Lt => o == Ordering::Less,
                CondOp::Le => o != Ordering::Greater,
                CondOp::Gt => o == Ordering::Greater,
                CondOp::Ge => o != Ordering::Less,
                CondOp::In | CondOp::Changed => false,
            },
        },
    }
}

/// The value of column `i` of a row as a scalar, None for null and NaN.
fn read(row: &duckdb::Row<'_>, i: usize, ty: ColumnType) -> Result<Option<Scalar>, QueryError> {
    Ok(match ty {
        ColumnType::Int | ColumnType::Enum => row
            .get::<_, Option<i64>>(i)?
            .map(|x| Scalar::Int(i128::from(x))),
        ColumnType::UInt => row
            .get::<_, Option<u64>>(i)?
            .map(|x| Scalar::Int(i128::from(x))),
        ColumnType::Float => row
            .get::<_, Option<f64>>(i)?
            .filter(|x| !x.is_nan())
            .map(Scalar::Float),
        ColumnType::Bool => row.get::<_, Option<bool>>(i)?.map(Scalar::Bool),
        ColumnType::Text => row.get::<_, Option<String>>(i)?.map(Scalar::Text),
        ColumnType::FloatList | ColumnType::IntList | ColumnType::TextList => None,
    })
}

/// All samples of the field's topic in time order. A child table field gives one sample per
/// main table row with the values of its child rows (none when the row has no children).
fn samples(ctx: &Ctx, rf: &ResolvedField) -> Result<Samples, QueryError> {
    ctx.shared
        .condition_reads
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    if !rf.child {
        let sql = format!(
            "SELECT \"t_ns\", {} FROM {} ORDER BY \"t_ns\", \"row\"",
            rf.column_sql,
            ident(&rf.table)
        );
        let mut stmt = ctx.prepare(&sql)?;
        let mut rows = stmt.query([])?;
        let (mut times, mut values) = (Vec::new(), Vec::new());
        while let Some(row) = rows.next()? {
            times.push(row.get::<_, i64>(0)?);
            values.push(read(row, 1, rf.ty)?.into_iter().collect());
        }
        return Ok(Samples { times, values });
    }
    let sql = format!(
        "SELECT \"parent_row\", {} FROM {} ORDER BY \"parent_row\", \"idx\"",
        rf.column_sql,
        ident(&rf.table)
    );
    let mut stmt = ctx.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut by_parent: HashMap<u64, Vec<Scalar>> = HashMap::new();
    while let Some(row) = rows.next()? {
        let parent = row.get::<_, u64>(0)?;
        let list = by_parent.entry(parent).or_default();
        if let Some(v) = read(row, 1, rf.ty)? {
            list.push(v);
        }
    }
    let sql = format!(
        "SELECT \"row\", \"t_ns\" FROM {} ORDER BY \"t_ns\", \"row\"",
        ident(&rf.entry)
    );
    let mut stmt = ctx.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let (mut times, mut values) = (Vec::new(), Vec::new());
    while let Some(row) = rows.next()? {
        let parent = row.get::<_, u64>(0)?;
        times.push(row.get::<_, i64>(1)?);
        values.push(by_parent.remove(&parent).unwrap_or_default());
    }
    Ok(Samples { times, values })
}

/// The length of a `changed` mark: a positive JSON number of seconds, 1 s when null.
fn change_mark_ns(field: &str, v: &Value) -> Result<i64, QueryError> {
    let s = match v {
        Value::Null => 1.0,
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        _ => return Err(bad_value(field, "changed takes seconds (a number) or null")),
    };
    let ns = secs_to_ns(s);
    if s.is_finite() && ns >= 1 {
        Ok(ns)
    } else {
        Err(bad_value(
            field,
            "changed takes a positive number of seconds",
        ))
    }
}

/// `[t, t + mark)` at every sample whose values differ from those of the last sample with a
/// value; samples without a value (null) are skipped.
fn changed_intervals(s: &Samples, mark_ns: i64) -> Vec<Interval> {
    let mut out = Vec::new();
    let mut last: Option<&Vec<Scalar>> = None;
    for (t, v) in s.times.iter().zip(&s.values) {
        if v.is_empty() {
            continue;
        }
        if last.is_some_and(|l| l != v) {
            out.push(Interval {
                t0_ns: *t,
                t1_ns: t.saturating_add(mark_ns),
            });
        }
        last = Some(v);
    }
    intervals::normalize(out)
}

/// A condition whose fields and values were checked against the schema; no sample was read yet.
enum Prepared {
    /// `changed`: the length of a mark in ns.
    Changed(ResolvedField, i64),
    Compare(ResolvedField, CondOp, Vec<Scalar>),
    /// A comparison on `@time` needs no samples.
    Time(Vec<Interval>),
    Area(Box<area::Area>),
}

/// Checks a comparison on a topic field.
fn prepare_field(
    ctx: &Ctx,
    field: &str,
    op: CondOp,
    value: &Value,
) -> Result<Prepared, QueryError> {
    let rf = resolve(ctx, field)?;
    // A whole list has no single value; `changed` would otherwise read nothing and match nothing.
    if matches!(
        rf.ty,
        ColumnType::FloatList | ColumnType::IntList | ColumnType::TextList
    ) {
        return Err(bad_value(
            field,
            "a list field is not compared; use one element ([i])",
        ));
    }
    if op == CondOp::Changed {
        let mark = change_mark_ns(field, value)?;
        return Ok(Prepared::Changed(rf, mark));
    }
    let targets = targets(&rf, op, value)?;
    Ok(Prepared::Compare(rf, op, targets))
}

/// Intervals of a comparison on a topic field.
fn field_intervals(
    ctx: &Ctx,
    rf: &ResolvedField,
    op: CondOp,
    targets: &[Scalar],
) -> Result<Vec<Interval>, QueryError> {
    let s = samples(ctx, rf)?;
    let ends = hold::sample_ends(&s.times, &rf.timing, hold::session_end_ns(ctx.schema));
    let hits = s
        .times
        .iter()
        .zip(&ends)
        .zip(&s.values)
        .filter(|(_, values)| values.iter().any(|v| matches(v, op, targets)))
        .map(|((&t0_ns, &t1_ns), _)| Interval { t0_ns, t1_ns })
        .collect();
    Ok(intervals::normalize(hits))
}

/// Intervals of a comparison on `@time`, the value in seconds since the session start, inside
/// the session span `[start_ns, end_ns + 1)`.
fn time_intervals(ctx: &Ctx, op: CondOp, value: &Value) -> Result<Vec<Interval>, QueryError> {
    let field = FieldRef::TIME;
    let start = ctx.schema.start_ns;
    let span = Interval {
        t0_ns: start,
        t1_ns: hold::session_end_ns(ctx.schema),
    };
    let instant = |v: &Value| -> Result<i64, QueryError> {
        let s = v
            .as_f64()
            .ok_or_else(|| bad_value(field, "@time takes seconds since the session start"))?;
        Ok(start.saturating_add(secs_to_ns(s)))
    };
    let point = |t: i64| Interval {
        t0_ns: t,
        t1_ns: t.saturating_add(1),
    };
    let before = |t: i64| Interval {
        t0_ns: span.t0_ns,
        t1_ns: t,
    };
    let from = |t: i64| Interval {
        t0_ns: t,
        t1_ns: span.t1_ns,
    };
    let raw = match op {
        CondOp::In => {
            let items = value
                .as_array()
                .ok_or_else(|| bad_value(field, "in takes a JSON array"))?;
            items
                .iter()
                .map(|v| instant(v).map(point))
                .collect::<Result<Vec<_>, _>>()?
        }
        CondOp::Changed => return Err(bad_value(field, "@time does not change")),
        _ => {
            let t = instant(value)?;
            match op {
                CondOp::Eq => vec![point(t)],
                CondOp::Ne => intervals::subtract(&[span], &[point(t)]),
                CondOp::Lt => vec![before(t)],
                CondOp::Le => vec![before(t.saturating_add(1))],
                CondOp::Gt => vec![from(t.saturating_add(1))],
                CondOp::Ge => vec![from(t)],
                CondOp::In | CondOp::Changed => Vec::new(),
            }
        }
    };
    Ok(intervals::clip(&intervals::normalize(raw), span))
}

/// Checks `cond` without reading a sample: what it reads, and its minimum duration in ns.
fn prepare(ctx: &Ctx, cond: &Condition) -> Result<(Prepared, Option<i64>), QueryError> {
    let (field, prepared) = match &cond.expr {
        CondExpr::Compare { field, op, value } if field == FieldRef::TIME => {
            (field, Prepared::Time(time_intervals(ctx, *op, value)?))
        }
        CondExpr::Compare { field, op, value } => (field, prepare_field(ctx, field, *op, value)?),
        CondExpr::InArea {
            x,
            y,
            x0,
            x1,
            y0,
            y1,
        } => {
            let area = area::prepare(ctx, x, y, [*x0, *x1, *y0, *y1])?;
            (x, Prepared::Area(Box::new(area)))
        }
    };
    let min_ns = match cond.min_duration_s {
        None => None,
        Some(s) if s.is_finite() && s >= 0.0 => Some(secs_to_ns(s)),
        Some(_) => {
            return Err(bad_value(
                field,
                "min_duration_s must be a non negative number",
            ));
        }
    };
    Ok((prepared, min_ns))
}

/// The matched time of `cond` over the whole session (not clipped), `min_duration_s` applied;
/// from the session's cache when the same expression was evaluated before.
pub(crate) fn condition_intervals(
    ctx: &Ctx,
    cond: &Condition,
) -> Result<Vec<Interval>, QueryError> {
    let cache = &ctx.shared.conditions;
    let key = ConditionCache::key(cond);
    if let Some(ivs) = cache.get(&key) {
        return Ok(ivs);
    }
    let ivs = evaluate(ctx, cond)?;
    cache.put(key, &ivs);
    Ok(ivs)
}

/// `condition_intervals` without the cache.
fn evaluate(ctx: &Ctx, cond: &Condition) -> Result<Vec<Interval>, QueryError> {
    let (prepared, min_ns) = prepare(ctx, cond)?;
    let ivs = match &prepared {
        Prepared::Changed(rf, mark) => changed_intervals(&samples(ctx, rf)?, *mark),
        Prepared::Compare(rf, op, targets) => field_intervals(ctx, rf, *op, targets)?,
        Prepared::Time(ivs) => ivs.clone(),
        Prepared::Area(area) => area::eval(ctx, area)?,
    };
    Ok(match min_ns {
        None => ivs,
        Some(min) => intervals::drop_shorter_than(&ivs, min),
    })
}

/// The intersection of `sets`; None when there are none.
fn intersect_all<'a>(mut sets: impl Iterator<Item = &'a Vec<Interval>>) -> Option<Vec<Interval>> {
    let first = sets.next()?.clone();
    Some(sets.fold(first, |acc, s| intervals::intersect(&acc, s)))
}

/// The keep set of evaluated conditions: `clip(window, intersect(Only) - union(Exclude))`,
/// None when no condition is Only or Exclude.
fn combine_keep(
    evaluated: &[(&Condition, Vec<Interval>)],
    window: Interval,
) -> Option<Vec<Interval>> {
    let of = |mode: CondMode| {
        evaluated
            .iter()
            .filter(move |(c, _)| c.mode == mode)
            .map(|(_, ivs)| ivs)
    };
    if of(CondMode::Only).next().is_none() && of(CondMode::Exclude).next().is_none() {
        return None;
    }
    let only = intersect_all(of(CondMode::Only)).unwrap_or_else(|| vec![window]);
    let exclude = intervals::normalize(of(CondMode::Exclude).flatten().copied().collect());
    Some(intervals::clip(
        &intervals::subtract(&only, &exclude),
        window,
    ))
}

/// A failure of the condition itself is kept (inner `Err`); an internal one (DuckDB, a cache
/// file) says nothing about the condition and fails the request.
fn own_failure<T>(result: Result<T, QueryError>) -> Result<Result<T, QueryError>, QueryError> {
    match result {
        Err(e) if e.code() == "internal" => Err(e),
        other => Ok(other),
    }
}

/// One entry per enabled condition in input order, with its error when it cannot be evaluated;
/// then "@keep" when an enabled Only or Exclude condition is left, then "@highlight" when an
/// enabled Highlight condition is left.
pub(crate) fn conditions(
    ctx: &Ctx,
    conds: &[Condition],
    window: Interval,
) -> Result<Vec<ConditionResult>, QueryError> {
    window.check()?;
    let mut evaluated: Vec<(&Condition, Vec<Interval>)> = Vec::new();
    let mut out: Vec<ConditionResult> = Vec::new();
    for c in conds.iter().filter(|c| c.enabled) {
        let (intervals, error) = match own_failure(condition_intervals(ctx, c))? {
            Ok(ivs) => {
                let clipped = intervals::clip(&ivs, window);
                evaluated.push((c, ivs));
                (clipped, None)
            }
            Err(e) => {
                let error = ConditionError {
                    code: e.code().to_string(),
                    message: e.to_string(),
                };
                (Vec::new(), Some(error))
            }
        };
        out.push(ConditionResult {
            id: c.id.clone(),
            intervals,
            error,
        });
    }
    let keep = combine_keep(&evaluated, window);
    let highlights = evaluated
        .iter()
        .filter(|(c, _)| c.mode == CondMode::Highlight)
        .map(|(_, ivs)| ivs);
    let highlight = intersect_all(highlights).map(|h| {
        let h = intervals::clip(&h, window);
        match &keep {
            Some(k) => intervals::intersect(&h, k),
            None => h,
        }
    });
    let combined = |id: &str, intervals| ConditionResult {
        id: id.to_string(),
        intervals,
        error: None,
    };
    out.extend(keep.map(|k| combined(KEEP_ID, k)));
    out.extend(highlight.map(|h| combined(HIGHLIGHT_ID, h)));
    Ok(out)
}

/// A condition of a view that could not be evaluated.
pub(crate) struct Failed {
    pub id: String,
    pub mode: CondMode,
    pub error: QueryError,
}

/// What the conditions leave of the window.
#[derive(Default)]
pub(crate) struct Kept {
    /// None when no enabled Only or Exclude condition is left.
    pub keep: Option<Vec<Interval>>,
    /// The enabled conditions that failed, in input order; `keep` does not know of them.
    pub failed: Vec<Failed>,
}

/// The keep set of `conds` inside `window`. Highlight conditions do not change the data: they
/// are checked, but their samples are not read.
pub(crate) fn keep_intervals(
    ctx: &Ctx,
    conds: &[Condition],
    window: Interval,
) -> Result<Kept, QueryError> {
    window.check()?;
    let mut evaluated: Vec<(&Condition, Vec<Interval>)> = Vec::new();
    let mut failed = Vec::new();
    for c in conds.iter().filter(|c| c.enabled) {
        let result = if c.mode == CondMode::Highlight {
            own_failure(prepare(ctx, c))?.map(|_| ())
        } else {
            own_failure(condition_intervals(ctx, c))?.map(|ivs| evaluated.push((c, ivs)))
        };
        if let Err(error) = result {
            failed.push(Failed {
                id: c.id.clone(),
                mode: c.mode,
                error,
            });
        }
    }
    Ok(Kept {
        keep: combine_keep(&evaluated, window),
        failed,
    })
}
