//! The TimeSeries kind (decision 0013): every series at its own topic's times, downsampled on
//! its own to min/max buckets, with null rows where the line must break.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use arrow::array::{ArrayRef, Float64Builder, Int64Builder, StringBuilder};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use rde_model::{
    Aggregate, Align, AlignMethod, Bin, ColumnType, Encoding, FieldRef, Interval, QueryRequest,
    ViewSpec,
};

use crate::fields::{ResolvedField, resolve};
use crate::frame::{BASE, Source, build_frame, keep_join_sql, x_uses_stamp};
use crate::result::{MAX_SPLITS, count};
use crate::run::effective_window;
use crate::session::{Ctx, literal};
use crate::{QueryError, hold, intervals, meta};

/// One output row of a series: time, value, bucket min and max (all null for a break). Samples
/// without a value (null, nan, inf) give no row in any mode; only breaks have a null value.
///
/// `t` is the plotted time (the stamp with `use_stamp`). The keep set is in receive time
/// (ruling R-M2-15), so a row also carries the receive times of the samples it stands for:
/// `rt0` of the first and `rt1` of the last one (equal for a raw row), and `lat`, the latency
/// `rt1 - t` that moves a receive time to the plotted clock (0 without `use_stamp`).
///
/// An `edge` row stands outside the window (ruling R-M2-45, see `Edges`): its `rt0` and `rt1`
/// are the receive time of the window edge it is drawn at, so the keep set decides on that time.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Row {
    t: i64,
    v: Option<f64>,
    lo: Option<f64>,
    hi: Option<f64>,
    rt0: i64,
    rt1: i64,
    lat: i64,
    edge: bool,
}

impl Row {
    fn gap(t: i64) -> Self {
        Row {
            t,
            v: None,
            lo: None,
            hi: None,
            rt0: t,
            rt1: t,
            lat: 0,
            edge: false,
        }
    }

    /// A row of one sample received at `rt` and plotted at `t`.
    fn sample(t: i64, rt: i64, v: Option<f64>, lo: Option<f64>, hi: Option<f64>) -> Self {
        Row {
            t,
            v,
            lo,
            hi,
            rt0: rt,
            rt1: rt,
            lat: rt - t,
            edge: false,
        }
    }

    /// An edge row: value `v` plotted at `t`, kept by the receive time `edge_rt` of the window
    /// edge, with the latency `lat` of its sample.
    fn edge(t: i64, v: f64, edge_rt: i64, lat: i64) -> Self {
        Row {
            t,
            v: Some(v),
            lo: Some(v),
            hi: Some(v),
            rt0: edge_rt,
            rt1: edge_rt,
            lat,
            edge: true,
        }
    }
}

/// One sample next to the window: plotted time, receive time, value and split text.
#[derive(Debug, Clone, PartialEq)]
struct EdgeSample {
    t: i64,
    rt: i64,
    v: f64,
    s: Option<String>,
}

/// The samples of a group next to the window (ruling R-M2-45): the samples with a value at the
/// last time before the window start that has one, as the events view reads it, and at the
/// first time at or after the window end that has one, one per split value (a topic with a split
/// of its own writes every split value in one record, at one time). They let the line of a slow
/// or on change field cross the window from its start to its end. Not read for time bins (an
/// aggregate of one outside sample means nothing).
#[derive(Debug, Clone, Default)]
struct Edges {
    prev: Vec<EdgeSample>,
    next: Vec<EdgeSample>,
}

/// Where the edge samples of a group are read.
enum EdgeSource {
    /// `src_sql` reads every row of the topic.
    Src,
    /// `src_sql` reads the aligned frame of the window only: an edge sample is found on
    /// `times_sql` (the series' own rows, as `src_sql` of a direct group) and read from the
    /// frame of `spec` over its time, so its split is matched as inside the window.
    Frame(Box<FrameEdges>),
}

/// What `EdgeSource::Frame` needs: the frame's spec, the series' field and its own rows.
struct FrameEdges {
    spec: ViewSpec,
    rf: ResolvedField,
    times_sql: String,
}

/// How the rows of a series were made, for the gap rule.
#[derive(Debug, Clone, Copy)]
enum Mode {
    /// One row per sample.
    Raw,
    /// First and last of each bucket of `width` ns from `t0`.
    Downsampled { t0: i64, width: i64 },
    /// One row per time bin of `bin` ns, at the bin start.
    Binned { bin: i64 },
}

/// A series group: one Y field (one series per split value) or one tooltip field.
struct Group {
    /// Name of the series without split (`<field>` or `tooltip:<field>`).
    name: String,
    /// `SELECT t, rt, k1, k2, v, sk, s FROM ...` with the plotted time, the receive time (the
    /// keep set is in receive time), two order keys, the value as a finite DOUBLE or null, the
    /// split sort key and the split text.
    src_sql: String,
    /// Count of the rows of the window whose time is a null stamp (use_stamp only).
    null_stamp_sql: Option<String>,
    /// Rows of an unmatched split value (null `s`) are left out (split by another topic).
    drop_null_split: bool,
    hold_ns: Option<i64>,
    is_y: bool,
    edge_source: EdgeSource,
}

/// Output of one group.
struct GroupOut {
    rows_in_window: u64,
    /// The window had rows but none of them got a matched split value.
    unmatched: bool,
    rows_after_conditions: u64,
    null_stamp_rows: u64,
    /// Width of the buckets when some series of the group was downsampled.
    bucket_ns: Option<i64>,
    series: Vec<(String, Vec<Row>)>,
}

/// The split value of samples whose split field has no value (as `__other__`, a name the UI
/// translates): apart from the text "null", and from rows without a matched split sample.
const NULL_SPLIT: &str = "__null__";

/// SQL of a finite DOUBLE value of a column of type `ty`, null for nan and inf.
fn value_sql(column: &str, ty: ColumnType, field: &str) -> Result<String, QueryError> {
    let double = match ty {
        ColumnType::Float | ColumnType::Int | ColumnType::UInt | ColumnType::Enum => {
            format!("CAST({column} AS DOUBLE)")
        }
        ColumnType::Bool => format!("CAST(CAST({column} AS TINYINT) AS DOUBLE)"),
        ColumnType::Text | ColumnType::FloatList | ColumnType::IntList | ColumnType::TextList => {
            return Err(QueryError::InvalidRequest(format!(
                "{field} is not a number (a list needs an index, [i])"
            )));
        }
    };
    Ok(format!("(CASE WHEN isfinite({double}) THEN {double} END)"))
}

/// The aggregate of a time bin over `v` (ordered by `o` for first and last).
fn aggregate_sql(aggregate: Aggregate) -> &'static str {
    match aggregate {
        Aggregate::Mean => "avg(v)",
        Aggregate::Min => "min(v)",
        Aggregate::Max => "max(v)",
        Aggregate::Count => "CAST(count(v) AS DOUBLE)",
        Aggregate::Median => "median(v)",
        Aggregate::Sum => "sum(v)",
        Aggregate::First => "arg_min(v, o)",
        Aggregate::Last => "arg_max(v, o)",
    }
}

/// `floor(x / n)` in exact integer arithmetic (DuckDB `//` and `%` truncate toward zero).
fn floor_div_sql(x: &str, n: i64) -> String {
    format!("(({x}) - ((({x}) % {n}) + {n}) % {n}) // {n}")
}

/// Count of the rows of `source` received in the window whose stamp time `t` is null.
pub(crate) fn null_stamp_sql(source: &Source, t: &str, window: Interval) -> String {
    format!(
        "SELECT count(*) FROM {} WHERE {BASE}.\"t_ns\" >= {} AND {BASE}.\"t_ns\" < {} AND {t} IS NULL",
        source.from_sql, window.t0_ns, window.t1_ns
    )
}

/// A group read directly from the tables of its topic; `split` is of the same topic.
fn direct_group(
    name: String,
    rf: &ResolvedField,
    split: Option<&ResolvedField>,
    use_stamp: bool,
    window: Interval,
    is_y: bool,
) -> Result<Group, QueryError> {
    let fields: Vec<&ResolvedField> = std::iter::once(rf).chain(split).collect();
    let source = Source::of(&fields, use_stamp)?;
    let t = source.time(rf, use_stamp)?;
    let [k1, k2] = source.order_keys();
    let v = value_sql(&source.column(rf), rf.ty, &rf.field)?;
    let (sk, s) = match split {
        Some(sf) => {
            let col = source.column(sf);
            (
                col.clone(),
                format!("coalesce(CAST({col} AS VARCHAR), '{NULL_SPLIT}')"),
            )
        }
        None => ("0".to_string(), "CAST(NULL AS VARCHAR)".to_string()),
    };
    let src_sql = format!(
        "SELECT {t} AS t, {BASE}.\"t_ns\" AS rt, {k1} AS k1, {k2} AS k2, {v} AS v, \
         {sk} AS sk, {s} AS s FROM {}",
        source.from_sql
    );
    let null_stamp_sql = use_stamp.then(|| null_stamp_sql(&source, &t, window));
    Ok(Group {
        name,
        src_sql,
        null_stamp_sql,
        drop_null_split: false,
        hold_ns: hold::hold_ns(&rf.timing),
        is_y,
        edge_source: EdgeSource::Src,
    })
}

/// A Y group split by a field of another topic: the split is matched onto the series' own
/// times through the frame of `align::aligned_frame` (base = the series' topic, on its stamps
/// with `use_stamp`; the split topic on its stamps with the split encoding's `use_stamp`).
fn matched_split_group(
    ctx: &Ctx,
    req: &QueryRequest,
    y: &Encoding,
    rf: &ResolvedField,
    use_stamp: bool,
    window: Interval,
) -> Result<Group, QueryError> {
    let mut spec = req.view.clone();
    // The frame of this Y alone: other encodings must not switch its topic to stamps.
    spec.encodings.y = vec![Encoding {
        use_stamp,
        ..y.clone()
    }];
    spec.encodings.tooltip.clear();
    spec.align = Some(Align {
        base: rf.entry.clone(),
        method: spec
            .align
            .as_ref()
            .map_or(AlignMethod::Previous, |a| a.method),
        tolerance_s: spec.align.as_ref().and_then(|a| a.tolerance_s),
    });
    let src_sql = matched_src_sql(ctx, &spec, rf, window)?;
    // The series' own rows (its topic on the same clock) to find the samples next to the window.
    let times_sql = direct_group(String::new(), rf, None, use_stamp, window, true)?.src_sql;
    let null_stamp_sql = if use_stamp {
        let source = Source::of(&[rf], true)?;
        Some(null_stamp_sql(&source, &source.time(rf, true)?, window))
    } else {
        None
    };
    Ok(Group {
        name: rf.field.clone(),
        src_sql,
        null_stamp_sql,
        drop_null_split: true,
        hold_ns: hold::hold_ns(&rf.timing),
        is_y: true,
        edge_source: EdgeSource::Frame(Box::new(FrameEdges {
            spec,
            rf: rf.clone(),
            times_sql,
        })),
    })
}

/// The `src_sql` of a matched split group over `window`: the frame of `spec` (based on the
/// series' topic) as `t, rt, k1, k2, v, sk, s`; `s` is null for a row without a matched split.
fn matched_src_sql(
    ctx: &Ctx,
    spec: &ViewSpec,
    rf: &ResolvedField,
    window: Interval,
) -> Result<String, QueryError> {
    let frame = build_frame(ctx, spec, std::slice::from_ref(&rf.field), window)?;
    let column = frame
        .columns
        .first()
        .ok_or_else(|| QueryError::InvalidRequest("a frame without columns".into()))?;
    let v = value_sql(&format!("f.\"{}\"", column.name), rf.ty, &rf.field)?;
    Ok(format!(
        "SELECT f.\"t_ns\" AS t, f.\"rt_ns\" AS rt, f.\"k1\" AS k1, f.\"k2\" AS k2, {v} AS v, \
         f.\"split\" AS sk, CASE WHEN f.\"split_matched\" \
         THEN coalesce(CAST(f.\"split\" AS VARCHAR), '{NULL_SPLIT}') END AS s FROM ({}) AS f",
        frame.sql
    ))
}

/// Where `edge_samples` looks: the rows where `filter` holds, at their latest time (`last`) or
/// their earliest, the one first in `order` among rows of the same time and split value.
struct EdgeLook<'a> {
    filter: &'a str,
    last: bool,
    order: &'a str,
}

/// Among rows of one time: the last in file order before the window, the first after it.
const PREV_ORDER: &str = "k1 DESC, k2 DESC";
const NEXT_ORDER: &str = "k1, k2";

/// For each of `looks`, in one statement: the rows with a value of `src_sql` (columns of
/// `Group::src_sql`) that it finds, one per split value, in split order; rows of an unmatched
/// split are skipped with `drop_null_split`.
fn edge_samples(
    ctx: &Ctx,
    src_sql: &str,
    looks: &[EdgeLook],
    drop_null_split: bool,
) -> Result<Vec<Vec<EdgeSample>>, QueryError> {
    let split = if drop_null_split {
        "AND s IS NOT NULL"
    } else {
        ""
    };
    let mut ctes = vec![format!("src AS ({src_sql})")];
    let mut parts = Vec::new();
    for (i, look) in looks.iter().enumerate() {
        let pick = if look.last { "max" } else { "min" };
        ctes.push(format!(
            "c{i} AS (SELECT * FROM src WHERE {} AND v IS NOT NULL {split})",
            look.filter
        ));
        parts.push(format!(
            "(SELECT {i} AS side, t, rt, v, s, sk FROM c{i} WHERE t = (SELECT {pick}(t) FROM c{i}) \
             QUALIFY row_number() OVER (PARTITION BY s ORDER BY {}) = 1)",
            look.order
        ));
    }
    let sql = format!(
        "WITH {} SELECT side, t, rt, v, s FROM ({}) ORDER BY side, sk NULLS LAST, s",
        ctes.join(", "),
        parts.join(" UNION ALL ")
    );
    let mut stmt = ctx.prepare(&sql)?;
    let mut out: Vec<Vec<EdgeSample>> = looks.iter().map(|_| Vec::new()).collect();
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            EdgeSample {
                t: row.get(1)?,
                rt: row.get(2)?,
                v: row.get(3)?,
                s: row.get(4)?,
            },
        ))
    })?;
    for row in rows {
        let (side, sample) = row?;
        if let Some(list) = usize::try_from(side).ok().and_then(|i| out.get_mut(i)) {
            list.push(sample);
        }
    }
    Ok(out)
}

/// The samples of `group` next to `window` (see `Edges`).
fn edges(ctx: &Ctx, group: &Group, window: Interval) -> Result<Edges, QueryError> {
    let before = format!("t < {}", window.t0_ns);
    let after = format!("t >= {}", window.t1_ns);
    let looks = [
        EdgeLook {
            filter: &before,
            last: true,
            order: PREV_ORDER,
        },
        EdgeLook {
            filter: &after,
            last: false,
            order: NEXT_ORDER,
        },
    ];
    match &group.edge_source {
        EdgeSource::Src => {
            let mut found =
                edge_samples(ctx, &group.src_sql, &looks, group.drop_null_split)?.into_iter();
            Ok(Edges {
                prev: found.next().unwrap_or_default(),
                next: found.next().unwrap_or_default(),
            })
        }
        EdgeSource::Frame(frame) => {
            let FrameEdges {
                spec,
                rf,
                times_sql,
            } = frame.as_ref();
            // The times of the series' own rows next to the window, then its rows of the frame
            // over each time (one sample has one matched split value).
            let own = edge_samples(ctx, times_sql, &looks, false)?;
            let at = |own: &[EdgeSample], last: bool| -> Result<Vec<EdgeSample>, QueryError> {
                let Some(own) = own.first() else {
                    return Ok(Vec::new());
                };
                let one = Interval {
                    t0_ns: own.t,
                    t1_ns: own.t.saturating_add(1),
                };
                let src = matched_src_sql(ctx, spec, rf, one)?;
                let look = EdgeLook {
                    filter: "true",
                    last,
                    order: if last { PREV_ORDER } else { NEXT_ORDER },
                };
                Ok(edge_samples(ctx, &src, &[look], true)?
                    .pop()
                    .unwrap_or_default())
            };
            Ok(Edges {
                prev: at(&own[0], true)?,
                next: at(&own[1], false)?,
            })
        }
    }
}

/// What the rows of a group in the window are, counted in one statement.
struct Counts {
    /// Rows in the window.
    in_window: u64,
    /// Rows in the window whose split value was matched (not null).
    matched: u64,
    /// Rows in the window that the keep set keeps.
    kept: u64,
    /// The split values with kept rows, in split order, with their count of values.
    splits: Vec<(Option<String>, u64)>,
}

/// The rows of `win` (see `count_group`) counted per split value, with the keep set `keep`.
fn group_counts(
    ctx: &Ctx,
    with: &str,
    keep: Option<&[Interval]>,
    drop_null_split: bool,
) -> Result<Counts, QueryError> {
    let (join, kept) = match keep {
        Some(list) => keep_join_sql("win.rt", list, true),
        None => (String::new(), "true".to_string()),
    };
    let sql = format!(
        "{with} SELECT s, count(*), count(*) FILTER (WHERE {kept}), count(v) FILTER (WHERE {kept}) \
         FROM win{join} GROUP BY sk, s ORDER BY sk NULLS LAST, s"
    );
    let mut stmt = ctx.prepare(&sql)?;
    let per_split = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let n = |x: i64| u64::try_from(x).unwrap_or(0);
    let mut counts = Counts {
        in_window: 0,
        matched: 0,
        kept: 0,
        splits: Vec::new(),
    };
    for (s, win, kept, values) in per_split {
        counts.in_window += n(win);
        counts.kept += n(kept);
        if s.is_some() {
            counts.matched += n(win);
        }
        if kept > 0 && !(drop_null_split && s.is_none()) {
            counts.splits.push((s, n(values)));
        }
    }
    Ok(counts)
}

/// The rows of one split value (`filter` on `kept`, see `count_group`) with `n` values: time bins,
/// every sample when they fit the budget, else min/max buckets; the bucket width when
/// downsampled.
fn split_rows(
    ctx: &Ctx,
    with: &str,
    filter: &str,
    n: u64,
    budget: u64,
    bin: Option<(i64, Aggregate)>,
    window: Interval,
) -> Result<(Vec<Row>, Mode, Option<i64>), QueryError> {
    if let Some((bin, aggregate)) = bin {
        let origin = ctx.schema.start_ns;
        let sql = format!(
            "{with} SELECT bkt, {}, min(v), max(v), min(rt), max(rt), max(rt - t) \
             FROM (SELECT v, rt, t, struct_pack(t := t, a := k1, b := k2) AS o, {} AS bkt \
             FROM kept WHERE {filter} AND v IS NOT NULL) GROUP BY bkt ORDER BY bkt",
            aggregate_sql(aggregate),
            floor_div_sql(&format!("t - ({origin})"), bin)
        );
        let mut stmt = ctx.prepare(&sql)?;
        let rows = stmt
            .query_map([], |r| {
                let b: i64 = r.get(0)?;
                Ok(Row {
                    t: origin + b * bin,
                    v: r.get(1)?,
                    lo: r.get(2)?,
                    hi: r.get(3)?,
                    rt0: r.get(4)?,
                    rt1: r.get(5)?,
                    // The largest latency of the bin: the keep end moved to the stamp clock.
                    lat: r.get(6)?,
                    edge: false,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        return Ok((rows, Mode::Binned { bin }, None));
    }
    if n <= budget {
        // Null values are left out (ruling R-M2-8): the row count stays at most `n`, and the hold
        // rule breaks the line, as in downsampled mode.
        let sql = format!(
            "{with} SELECT t, rt, v FROM kept WHERE {filter} AND v IS NOT NULL ORDER BY t, k1, k2"
        );
        let mut stmt = ctx.prepare(&sql)?;
        let rows = stmt
            .query_map([], |r| {
                let v: Option<f64> = r.get(2)?;
                Ok(Row::sample(r.get(0)?, r.get(1)?, v, v, v))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        return Ok((rows, Mode::Raw, None));
    }
    let buckets = i64::try_from((budget / 2).max(1)).unwrap_or(1);
    let width = ((window.len_ns() + buckets - 1) / buckets).max(1);
    let sql = format!(
        "{with} SELECT arg_min(t, o), arg_min(v, o), arg_max(t, o), arg_max(v, o), min(v), max(v), \
         arg_min(rt, o), arg_max(rt, o) \
         FROM (SELECT t, rt, v, struct_pack(t := t, a := k1, b := k2) AS o, (t - ({})) // {width} AS bkt \
         FROM kept WHERE {filter} AND v IS NOT NULL) GROUP BY bkt ORDER BY bkt",
        window.t0_ns
    );
    let mut stmt = ctx.prepare(&sql)?;
    let buckets = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, Option<f64>>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, Option<f64>>(3)?,
                r.get::<_, Option<f64>>(4)?,
                r.get::<_, Option<f64>>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, i64>(7)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut rows = Vec::with_capacity(buckets.len() * 2);
    for (tf, vf, tl, vl, lo, hi, rtf, rtl) in buckets {
        rows.push(Row::sample(tf, rtf, vf, lo, hi));
        if tl != tf {
            rows.push(Row::sample(tl, rtl, vl, lo, hi));
        }
    }
    let mode = Mode::Downsampled {
        t0: window.t0_ns,
        width,
    };
    Ok((rows, mode, Some(width)))
}

/// A group read as far as its counts and the samples next to the window.
struct Counted<'a> {
    group: &'a Group,
    /// The `WITH` of its statements: `src`, `win` (the window) and `kept` (the keep set).
    with: String,
    edges: Edges,
    counts: Counts,
    null_stamp_rows: u64,
}

impl Counted<'_> {
    /// The samples before the window that are still valid at its start (on change: always;
    /// periodic: within the hold).
    fn valid_prev(&self, window: Interval) -> impl Iterator<Item = &EdgeSample> {
        let hold = self.group.hold_ns;
        (self.edges.prev.iter()).filter(move |e| hold.is_none_or(|h| window.t0_ns - e.t <= h))
    }

    /// Those of `valid_prev` that are drawn, as the window start is kept.
    fn carried(&self, window: Interval, keep: Option<&[Interval]>) -> Vec<&EdgeSample> {
        self.valid_prev(window)
            .filter(|e| kept_at(keep, prev_rt(window, e)))
            .collect()
    }

    /// The split values of the series with something to draw and their count of values, in split
    /// order; those of a carried sample alone (none in the window) are last.
    fn splits(&self, carried: &[&EdgeSample]) -> Vec<(Option<String>, u64)> {
        let is_carried = |s: &Option<String>| carried.iter().any(|e| e.s == *s);
        let mut splits: Vec<(Option<String>, u64)> = (self.counts.splits.iter())
            .filter(|(s, n)| *n > 0 || is_carried(s))
            .cloned()
            .collect();
        for e in carried {
            if !splits.iter().any(|(s, _)| *s == e.s) {
                splits.push((e.s.clone(), 0));
            }
        }
        splits
    }
}

/// Whether the keep set (normalized; None: everything) holds the receive time `rt`.
fn kept_at(keep: Option<&[Interval]>, rt: i64) -> bool {
    keep.is_none_or(|k| intervals::contains(k, rt))
}

/// The receive time of the window start on the clock of the sample `e`.
fn prev_rt(window: Interval, e: &EdgeSample) -> i64 {
    window.t0_ns + (e.rt - e.t)
}

/// Counts the rows of one group and reads the samples next to the window, but not for time bins
/// (`binned`, see `Edges`).
fn count_group<'a>(
    ctx: &Ctx,
    group: &'a Group,
    window: Interval,
    keep: Option<&[Interval]>,
    binned: bool,
) -> Result<Counted<'a>, QueryError> {
    let kept = match keep {
        Some(list) => {
            let (join, kept) = keep_join_sql("win.rt", list, false);
            format!("SELECT win.* FROM win{join} WHERE {kept}")
        }
        None => "SELECT * FROM win".to_string(),
    };
    let with = format!(
        "WITH src AS ({}), \
         win AS (SELECT * FROM src WHERE t >= {} AND t < {}), \
         kept AS ({kept})",
        group.src_sql, window.t0_ns, window.t1_ns
    );
    let edges = if binned {
        Edges::default()
    } else {
        edges(ctx, group, window)?
    };
    let counts = group_counts(ctx, &with, keep, group.drop_null_split)?;
    let null_stamp_rows = match &group.null_stamp_sql {
        Some(sql) => count(ctx, sql)?,
        None => 0,
    };
    Ok(Counted {
        group,
        with,
        edges,
        counts,
        null_stamp_rows,
    })
}

/// The order of two split texts as in the results: by number when `numeric` (a number, or the
/// code of an enum), else by text; samples without a value last.
fn split_order(a: &str, b: &str, numeric: bool) -> Ordering {
    let number = |s: &str| s.parse::<f64>().ok().filter(|_| numeric);
    (a == NULL_SPLIT)
        .cmp(&(b == NULL_SPLIT))
        .then_with(|| match (number(a), number(b)) {
            (Some(x), Some(y)) => x.total_cmp(&y),
            _ => Ordering::Equal,
        })
        .then_with(|| a.cmp(b))
}

/// The split values a view draws, the [`MAX_SPLITS`] with the most values over all its Y fields
/// (of equal ones the first in value order), and how many values are left out. Each is a series
/// with statements of its own, so a split by a counter would run for minutes.
fn drawn_splits<'a>(
    groups: impl Iterator<Item = &'a Counted<'a>>,
    window: Interval,
    keep: Option<&[Interval]>,
    numeric: bool,
) -> (HashSet<String>, usize) {
    let mut totals: HashMap<String, u64> = HashMap::new();
    for group in groups {
        for (s, n) in group.splits(&group.carried(window, keep)) {
            if let Some(s) = s {
                *totals.entry(s).or_default() += n;
            }
        }
    }
    let mut ranked: Vec<(String, u64)> = totals.into_iter().collect();
    ranked.sort_by(|(a, n), (b, m)| m.cmp(n).then_with(|| split_order(a, b, numeric)));
    let left_out = ranked.len().saturating_sub(MAX_SPLITS);
    ranked.truncate(MAX_SPLITS);
    (ranked.into_iter().map(|(s, _)| s).collect(), left_out)
}

/// Reads the rows of the split values `drawn` of a counted group.
#[allow(clippy::too_many_arguments)]
fn draw_group(
    ctx: &Ctx,
    counted: &Counted,
    drawn: &HashSet<String>,
    window: Interval,
    keep: Option<&[Interval]>,
    budget: u64,
    bin: Option<(i64, Aggregate)>,
    session_end_ns: i64,
) -> Result<GroupOut, QueryError> {
    let Counted {
        group,
        with,
        edges,
        counts,
        null_stamp_rows,
    } = counted;
    // A sample before the window counts as a row of the window when its line reaches into the
    // window (another row with a value follows it), or when only the keep set left it out.
    let carried = counted.carried(window, keep);
    // The receive time of the last ns of the window on the sample's clock.
    let end_rt = |lat: i64| window.t1_ns - 1 + lat;
    let kept_at = |rt: i64| kept_at(keep, rt);
    let next: Vec<&EdgeSample> = edges
        .next
        .iter()
        .filter(|e| kept_at(end_rt(e.rt - e.t)))
        .collect();

    // Carried samples are added below, per series, when their line reaches into the window.
    let valid_prev = counted.valid_prev(window).count();
    let mut rows_in_window = counts.in_window + (valid_prev - carried.len()) as u64;
    let mut rows_after_conditions = counts.kept;
    let unmatched =
        group.drop_null_split && valid_prev == 0 && counts.in_window > 0 && counts.matched == 0;

    let keep_ends: Vec<i64> = keep.map_or_else(Vec::new, |k| k.iter().map(|i| i.t1_ns).collect());
    let mut bucket_ns = None;
    let mut series = Vec::new();
    let splits = counted.splits(&carried).into_iter();
    for (s, n) in splits.filter(|(s, _)| s.as_ref().is_none_or(|s| drawn.contains(s))) {
        let name = match &s {
            Some(s) => format!("{}|{s}", group.name),
            None => group.name.clone(),
        };
        let filter = match &s {
            Some(s) => format!("s = {}", literal(s)),
            None => "true".to_string(),
        };
        let (rows, mode, width) = split_rows(ctx, with, &filter, n, budget, bin, window)?;
        bucket_ns = bucket_ns.or(width);
        // Time bins carry nothing from outside the window (see `Edges`).
        let rows = if bin.is_some() {
            rows
        } else {
            with_edges(
                rows,
                &s,
                &carried,
                &next,
                edges,
                group.hold_ns,
                |e| (prev_rt(window, e), end_rt(e.rt - e.t)),
                window,
                session_end_ns,
                &kept_at,
            )
        };
        let mut rows = with_breaks(rows, mode, group.hold_ns, &keep_ends);
        if bin.is_some() {
            // A bin that starts before the window is shown from the window start. After the
            // breaks, which need the true bin starts.
            for row in &mut rows {
                row.t = row.t.max(window.t0_ns);
            }
        }
        // A carried sample counts when a row with a value follows it (its line is drawn).
        if rows.first().is_some_and(|r| r.edge && r.t < window.t0_ns)
            && rows.get(1).is_some_and(|r| r.v.is_some())
        {
            rows_in_window += 1;
            rows_after_conditions += 1;
        }
        series.push((name, rows));
    }
    Ok(GroupOut {
        rows_in_window,
        unmatched,
        rows_after_conditions,
        null_stamp_rows: *null_stamp_rows,
        bucket_ns,
        series,
    })
}

/// `rows` of the series of split `s` with the edge rows (see `Edges`): the carried sample
/// before them and the next sample after them, when they belong to this split. An on change
/// series without a split whose last sample is the last one of the session holds it to the
/// window end (its value is valid up to the session end, `hold::sample_ends`). `edge_rts` gives
/// the receive times of the window start and end on a sample's clock, `kept_at` whether a
/// receive time is kept.
#[allow(clippy::too_many_arguments)]
fn with_edges(
    rows: Vec<Row>,
    s: &Option<String>,
    carried: &[&EdgeSample],
    next: &[&EdgeSample],
    edges: &Edges,
    hold: Option<i64>,
    edge_rts: impl Fn(&EdgeSample) -> (i64, i64),
    window: Interval,
    session_end_ns: i64,
    kept_at: &impl Fn(i64) -> bool,
) -> Vec<Row> {
    let mut out = Vec::with_capacity(rows.len() + 2);
    if let Some(e) = carried.iter().find(|e| e.s == *s) {
        out.push(Row::edge(e.t, e.v, edge_rts(e).0, e.rt - e.t));
    }
    out.extend(rows);
    let Some(last) = out.last().copied() else {
        return out;
    };
    if let Some(e) = next.iter().find(|e| e.s == *s) {
        out.push(Row::edge(e.t, e.v, edge_rts(e).1, e.rt - e.t));
    } else if edges.next.is_empty()
        && hold.is_none()
        && s.is_none()
        && window.t1_ns <= session_end_ns
        && let Some(v) = last.v
    {
        let rt = window.t1_ns - 1 + last.lat;
        if kept_at(rt) {
            out.push(Row::edge(window.t1_ns, v, rt, last.lat));
        }
    }
    out
}

/// Inserts a null row between two rows where the line must break: where the receive times of the
/// two rows are in different keep intervals (a keep gap lies between them), at the end of the
/// earlier row's keep interval moved to the plotted clock by that row's latency (`Row::lat`, 0
/// without `use_stamp`) and kept inside the two rows' times. Binned rows stand for many receive
/// times, so there a break is the first keep end, moved by the latency, between the two bins'
/// start times (the keep end alone without `use_stamp`). Or, for a periodic topic (`hold` set),
/// where the hold of the earlier row ends before the next (raw: `t + hold`; downsampled: only
/// between buckets; binned: when the bins are more than a bin and the hold apart, at the end of
/// the earlier bin). With both, the earlier position wins.
fn with_breaks(rows: Vec<Row>, mode: Mode, hold: Option<i64>, keep_ends: &[i64]) -> Vec<Row> {
    let mut out = Vec::with_capacity(rows.len());
    for (i, row) in rows.iter().enumerate() {
        if i > 0 {
            let prev = &rows[i - 1];
            let p = prev.t;
            let q = row.t;
            let keep_end = if matches!(mode, Mode::Binned { .. }) {
                // A bin has no single receive time: the first keep end after the earlier bin,
                // moved to the plotted clock, that is before the next bin.
                let moved = |e: i64| e - prev.lat;
                keep_ends
                    .get(keep_ends.partition_point(|&e| moved(e) <= p))
                    .map(|&e| moved(e))
                    .filter(|&e| e < q)
            } else {
                let end_of = |rt: i64| keep_ends.partition_point(|&e| e <= rt);
                Some(end_of(prev.rt1))
                    .filter(|&k| k != end_of(row.rt0))
                    .and_then(|k| keep_ends.get(k))
                    .map(|&e| (e - prev.lat).clamp(p, p.max(q)))
            };
            let gap = hold.and_then(|h| match mode {
                // An edge row is a sample of its own, outside every bucket.
                _ if prev.edge || row.edge => (q - p > h).then_some(p + h),
                Mode::Raw => (q - p > h).then_some(p + h),
                Mode::Downsampled { t0, width } => {
                    ((p - t0) / width != (q - t0) / width && q - p > h).then_some(p + h)
                }
                Mode::Binned { bin } => (q - p - bin > h).then_some(p + bin),
            });
            if let Some(t) = [keep_end, gap].into_iter().flatten().min() {
                out.push(Row::gap(t));
            }
        }
        out.push(*row);
    }
    out
}

/// Time bins of `bin` ns from `origin` that `window` touches.
fn bins_in(window: Interval, origin: i64, bin: i64) -> i64 {
    let first = (window.t0_ns - origin).div_euclid(bin);
    let last = (window.t1_ns - 1 - origin).div_euclid(bin);
    last - first + 1
}

/// `bin` made wider by a whole factor so that at most `max` bins (at least 2) touch `window` (bins
/// start at `origin`, the session start); `bin` itself when it fits. The factor is the smallest
/// one when one of the first three tried fits, which is the usual case.
fn capped_bin(window: Interval, origin: i64, bin: i64, max: u32) -> i64 {
    // A window not on a bin start touches two bins whatever their width, so one is never enough.
    let max = i64::from(max.max(2));
    let n = bins_in(window, origin, bin);
    if n <= max {
        return bin;
    }
    // The smallest factor that can fit; a partly covered bin at each end can add one, so try the
    // next two as well.
    let k = (n + max - 1) / max;
    for k in k..k + 3 {
        if bins_in(window, origin, bin.saturating_mul(k)) <= max {
            return bin.saturating_mul(k);
        }
    }
    // Always fits: a width of at least window / (max - 1) touches at most max bins.
    bin.saturating_mul((n + max - 2) / (max - 1))
}

fn y_field(enc: &Encoding) -> Result<&str, QueryError> {
    if enc.field == FieldRef::TIME {
        return Err(QueryError::InvalidRequest(
            "@time is the X of a time series, not a Y".into(),
        ));
    }
    Ok(&enc.field)
}

/// The time series of `req` with the keep set `keep` (None: no Only/Exclude condition).
pub(crate) fn timeseries(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    let window = effective_window(req)?;
    let enc = &req.view.encodings;
    let mut bin = None;
    if let Some(x) = &enc.x {
        if x.field != FieldRef::TIME {
            return Err(QueryError::InvalidRequest(format!(
                "the X of a time series is @time, not {}",
                x.field
            )));
        }
        match x.bin {
            None => {}
            Some(Bin::TimeNs(n)) if n > 0 => bin = Some(n),
            Some(other) => {
                return Err(QueryError::InvalidRequest(format!(
                    "bin {other:?} of @time: a time bin is TimeNs(n), n > 0"
                )));
            }
        }
    }
    // At most max_points_per_series bins per series: wider bins above it.
    let bin = bin.map(|b| {
        capped_bin(
            window,
            ctx.schema.start_ns,
            b,
            ctx.opts.max_points_per_series,
        )
    });
    let stamp_all = x_uses_stamp(&req.view);
    // Not clipped to the window: rows are windowed on the plotted time, the keep set is in receive
    // time (see `frame::keep_window`).
    let keep: Option<Vec<Interval>> = keep.map(|k| intervals::normalize(k.to_vec()));

    let split = match &enc.split {
        Some(s) if s.field != FieldRef::TIME => Some(resolve(ctx, &s.field)?),
        _ => None,
    };
    let mut groups = Vec::new();
    // A split of another topic on its stamps (split encoding use_stamp) in some Y group.
    let mut split_on_stamps = None;
    for y in &enc.y {
        let rf = resolve(ctx, y_field(y)?)?;
        let use_stamp = y.use_stamp || stamp_all;
        let binning = bin.map(|b| (b, y.aggregate.unwrap_or(Aggregate::Mean)));
        let group = match &split {
            Some(sf) if sf.entry != rf.entry => {
                if enc.split.as_ref().is_some_and(|s| s.use_stamp) {
                    split_on_stamps = Some(sf);
                }
                matched_split_group(ctx, req, y, &rf, use_stamp, window)?
            }
            other => direct_group(
                rf.field.clone(),
                &rf,
                other.as_ref(),
                use_stamp,
                window,
                true,
            )?,
        };
        groups.push((group, binning));
    }
    for tip in &enc.tooltip {
        let rf = resolve(ctx, y_field(tip)?)?;
        let use_stamp = tip.use_stamp || stamp_all;
        let binning = bin.map(|b| (b, tip.aggregate.unwrap_or(Aggregate::Mean)));
        let group = direct_group(
            format!("tooltip:{}", rf.field),
            &rf,
            None,
            use_stamp,
            window,
            false,
        )?;
        groups.push((group, binning));
    }

    let budget = (2 * u64::from(req.pixel_width)).min(u64::from(ctx.opts.max_points_per_series));
    let mut rows_in_window = 0;
    let mut rows_after_conditions = 0;
    let mut null_stamps: BTreeMap<String, u64> = BTreeMap::new();
    let mut unmatched: Vec<String> = Vec::new();
    // Rows of the split topic left out by a null stamp are counted once under the split field
    // (R-M2-3), not per Y group.
    if let Some(sf) = split_on_stamps {
        let source = Source::of(&[sf], true)?;
        let n = count(
            ctx,
            &null_stamp_sql(&source, &source.time(sf, true)?, window),
        )?;
        if n > 0 {
            null_stamps.insert(sf.field.clone(), n);
        }
    }
    let mut bucket_ns = None;
    let mut names = StringBuilder::new();
    let mut t_ns = Int64Builder::new();
    let mut v = Float64Builder::new();
    let mut v_min = Float64Builder::new();
    let mut v_max = Float64Builder::new();
    let session_end_ns = hold::session_end_ns(ctx.schema);
    // Every group is counted before one is drawn: all Y fields draw the same split values.
    let keep = keep.as_deref();
    let counted = groups
        .iter()
        .map(|(group, binning)| count_group(ctx, group, window, keep, binning.is_some()))
        .collect::<Result<Vec<_>, _>>()?;
    let numeric = (split.as_ref()).is_some_and(|sf| {
        matches!(
            sf.ty,
            ColumnType::Int | ColumnType::UInt | ColumnType::Enum | ColumnType::Float
        )
    });
    let (drawn, left_out) = drawn_splits(counted.iter(), window, keep, numeric);
    for (counted, (group, binning)) in counted.iter().zip(&groups) {
        let out = draw_group(
            ctx,
            counted,
            &drawn,
            window,
            keep,
            budget,
            *binning,
            session_end_ns,
        )?;
        if group.is_y {
            rows_in_window += out.rows_in_window;
            rows_after_conditions += out.rows_after_conditions;
        }
        if out.unmatched {
            unmatched.push(group.name.clone());
        }
        if out.null_stamp_rows > 0 {
            *null_stamps.entry(group.name.clone()).or_default() += out.null_stamp_rows;
        }
        bucket_ns = bucket_ns.or(out.bucket_ns);
        for (name, rows) in out.series {
            for r in rows {
                names.append_value(&name);
                t_ns.append_value(r.t);
                v.append_option(r.v);
                v_min.append_option(r.lo);
                v_max.append_option(r.hi);
            }
        }
    }

    let metadata: std::collections::HashMap<String, String> = [
        (meta::KIND, "timeseries".to_string()),
        (meta::DOWNSAMPLED, bucket_ns.is_some().to_string()),
        (meta::BASE_ENTRY, String::new()),
        (meta::ROWS_IN_WINDOW, rows_in_window.to_string()),
        (
            meta::ROWS_AFTER_CONDITIONS,
            rows_after_conditions.to_string(),
        ),
        (
            meta::UNMATCHED_SERIES,
            serde_json::to_string(&unmatched).unwrap_or_else(|_| "[]".to_string()),
        ),
        // The width of the time bins used, else of the buckets when downsampled.
        (meta::BUCKET_NS, bin.or(bucket_ns).unwrap_or(0).to_string()),
        (
            meta::NULL_STAMP_ROWS,
            serde_json::to_string(&null_stamps).unwrap_or_else(|_| "{}".to_string()),
        ),
        (meta::SPLIT_VALUES_LEFT_OUT, left_out.to_string()),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v))
    .collect();
    let schema = Schema::new(vec![
        Field::new("series", DataType::Utf8, false),
        Field::new("t_ns", DataType::Int64, false),
        Field::new("v", DataType::Float64, true),
        Field::new("v_min", DataType::Float64, true),
        Field::new("v_max", DataType::Float64, true),
    ])
    .with_metadata(metadata);
    let columns: Vec<ArrayRef> = vec![
        Arc::new(names.finish()),
        Arc::new(t_ns.finish()),
        Arc::new(v.finish()),
        Arc::new(v_min.finish()),
        Arc::new(v_max.finish()),
    ];
    Ok(RecordBatch::try_new(Arc::new(schema), columns)?)
}

#[cfg(test)]
mod bin_cap_tests {
    use super::{bins_in, capped_bin};
    use rde_model::Interval;
    use std::sync::mpsc;
    use std::time::Duration;

    fn window(t0_ns: i64, t1_ns: i64) -> Interval {
        Interval { t0_ns, t1_ns }
    }

    /// capped_bin on another thread, None when it does not answer within a second.
    fn capped_in_time(w: Interval, origin: i64, bin: i64, max: u32) -> Option<i64> {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(capped_bin(w, origin, bin, max));
        });
        rx.recv_timeout(Duration::from_secs(1)).ok()
    }

    #[test]
    fn a_cap_of_one_point_over_the_session_start_ends() {
        // the window starts before the session start (origin 0): every width touches 2 bins
        let w = window(-5, 10);
        for max in [0, 1, 2] {
            let bin = capped_in_time(w, 0, 1, max).expect("capped_bin did not end");
            assert!(
                bins_in(w, 0, bin) <= i64::from(max.max(2)),
                "max {max} bin {bin}"
            );
        }
    }

    #[test]
    fn a_tiny_bin_over_a_long_window_is_capped_at_once() {
        // 1 ns bins over a year, with a window not aligned to the bins
        let year = 365 * 24 * 3600 * 1_000_000_000_i64;
        let w = window(7, year + 3);
        let bin = capped_in_time(w, 0, 1, 5000).expect("capped_bin took too long");
        assert!(bins_in(w, 0, bin) <= 5000);
        // close to the smallest width that fits
        assert!(bin <= year / 4999 + 1, "bin {bin}");
    }
}
