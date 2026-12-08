//! The TimeSeries kind (decision 0013): every series at its own topic's times, downsampled on
//! its own to min/max buckets, with null rows where the line must break.

use std::collections::BTreeMap;
use std::sync::Arc;

use arrow::array::{ArrayRef, Float64Builder, Int64Builder, StringBuilder};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use rde_model::{
    Aggregate, Align, AlignMethod, Bin, ColumnType, Encoding, FieldRef, Interval, QueryRequest,
};

use crate::fields::{ResolvedField, resolve};
use crate::frame::{BASE, Source, build_frame, intervals_sql, x_uses_stamp};
use crate::run::effective_window;
use crate::session::{Ctx, ident, literal};
use crate::{QueryError, hold, intervals, meta};

/// One output row of a series: time, value, bucket min and max (all null for a break). Samples
/// without a value (null, nan, inf) give no row in any mode; only breaks have a null value.
///
/// `t` is the plotted time (the stamp with `use_stamp`). The keep set is in receive time
/// (ruling R-M2-15), so a row also carries the receive times of the samples it stands for:
/// `rt0` of the first and `rt1` of the last one (equal for a raw row), and `lat`, the latency
/// `rt1 - t` that moves a receive time to the plotted clock (0 without `use_stamp`).
#[derive(Debug, Clone, Copy, PartialEq)]
struct Row {
    t: i64,
    v: Option<f64>,
    lo: Option<f64>,
    hi: Option<f64>,
    rt0: i64,
    rt1: i64,
    lat: i64,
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
        }
    }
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
fn null_stamp_sql(source: &Source, t: &str, window: Interval) -> String {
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
                format!("coalesce(CAST({col} AS VARCHAR), 'null')"),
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
    let frame = build_frame(ctx, &spec, std::slice::from_ref(&rf.field), window)?;
    let column = frame
        .columns
        .first()
        .ok_or_else(|| QueryError::InvalidRequest("a frame without columns".into()))?;
    let v = value_sql(&format!("f.\"{}\"", column.name), rf.ty, &rf.field)?;
    let src_sql = format!(
        "SELECT f.\"t_ns\" AS t, f.\"rt_ns\" AS rt, 0 AS k1, 0 AS k2, {v} AS v, f.\"split\" AS sk, \
         CAST(f.\"split\" AS VARCHAR) AS s FROM ({}) AS f",
        frame.sql
    );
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
    })
}

fn count(ctx: &Ctx, sql: &str) -> Result<u64, QueryError> {
    let n: i64 = ctx.conn.query_row(sql, [], |r| r.get(0))?;
    Ok(u64::try_from(n).unwrap_or(0))
}

/// Reads the rows of one group.
fn run_group(
    ctx: &Ctx,
    group: &Group,
    window: Interval,
    keep: Option<&[Interval]>,
    budget: u64,
    bin: Option<(i64, Aggregate)>,
) -> Result<GroupOut, QueryError> {
    let keep_join = match keep {
        Some(list) => format!(
            "JOIN {} AS kk ON win.rt >= kk.t0 AND win.rt < kk.t1",
            intervals_sql(list)
        ),
        None => String::new(),
    };
    let with = format!(
        "WITH src AS ({}), \
         win AS (SELECT * FROM src WHERE t >= {} AND t < {}), \
         kept AS (SELECT win.* FROM win {keep_join})",
        group.src_sql, window.t0_ns, window.t1_ns
    );
    let rows_in_window = count(ctx, &format!("{with} SELECT count(*) FROM win"))?;
    let rows_after_conditions = count(ctx, &format!("{with} SELECT count(*) FROM kept"))?;
    let null_stamp_rows = match &group.null_stamp_sql {
        Some(sql) => count(ctx, sql)?,
        None => 0,
    };
    let unmatched = group.drop_null_split
        && rows_in_window > 0
        && count(
            ctx,
            &format!("{with} SELECT count(*) FROM win WHERE s IS NOT NULL"),
        )? == 0;

    let null_split = if group.drop_null_split {
        "WHERE s IS NOT NULL"
    } else {
        ""
    };
    let mut stmt = ctx.conn.prepare(&format!(
        "{with} SELECT s, count(v) FROM kept {null_split} GROUP BY sk, s ORDER BY sk NULLS LAST, s"
    ))?;
    let splits: Vec<(Option<String>, i64)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;

    let keep_ends: Vec<i64> = keep.map_or_else(Vec::new, |k| k.iter().map(|i| i.t1_ns).collect());
    let mut bucket_ns = None;
    let mut series = Vec::new();
    for (s, n) in splits {
        let name = match &s {
            Some(s) => format!("{}|{s}", group.name),
            None => group.name.clone(),
        };
        let filter = match &s {
            Some(s) => format!("s = {}", literal(s)),
            None => "true".to_string(),
        };
        let n = u64::try_from(n).unwrap_or(0);
        let (rows, mode) = if let Some((bin, aggregate)) = bin {
            let origin = ctx.schema.start_ns;
            let sql = format!(
                "{with} SELECT bkt, {}, min(v), max(v), min(rt), max(rt), max(rt - t) \
                 FROM (SELECT v, rt, t, struct_pack(t := t, a := k1, b := k2) AS o, {} AS bkt FROM kept WHERE {filter} AND v IS NOT NULL) GROUP BY bkt ORDER BY bkt",
                aggregate_sql(aggregate),
                floor_div_sql(&format!("t - ({origin})"), bin)
            );
            let mut stmt = ctx.conn.prepare(&sql)?;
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
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            (rows, Mode::Binned { bin })
        } else if n <= budget {
            // Null values are left out (ruling R-M2-8): the row count stays at most `n`, and the
            // hold rule below breaks the line, as in downsampled mode.
            let sql = format!(
                "{with} SELECT t, rt, v FROM kept WHERE {filter} AND v IS NOT NULL ORDER BY t, k1, k2"
            );
            let mut stmt = ctx.conn.prepare(&sql)?;
            let rows = stmt
                .query_map([], |r| {
                    let v: Option<f64> = r.get(2)?;
                    Ok(Row::sample(r.get(0)?, r.get(1)?, v, v, v))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            (rows, Mode::Raw)
        } else {
            let buckets = i64::try_from((budget / 2).max(1)).unwrap_or(1);
            let width = (window.len_ns() + buckets - 1) / buckets;
            let width = width.max(1);
            bucket_ns = Some(width);
            let sql = format!(
                "{with} SELECT arg_min(t, o), arg_min(v, o), arg_max(t, o), arg_max(v, o), min(v), max(v), \
                 arg_min(rt, o), arg_max(rt, o) \
                 FROM (SELECT t, rt, v, struct_pack(t := t, a := k1, b := k2) AS o, (t - ({})) // {width} AS bkt \
                 FROM kept WHERE {filter} AND v IS NOT NULL) GROUP BY bkt ORDER BY bkt",
                window.t0_ns
            );
            let mut stmt = ctx.conn.prepare(&sql)?;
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
            (
                rows,
                Mode::Downsampled {
                    t0: window.t0_ns,
                    width,
                },
            )
        };
        series.push((name, with_breaks(rows, mode, group.hold_ns, &keep_ends)));
    }
    Ok(GroupOut {
        rows_in_window,
        unmatched,
        rows_after_conditions,
        null_stamp_rows,
        bucket_ns,
        series,
    })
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

fn y_field(enc: &Encoding) -> Result<&str, QueryError> {
    if enc.field == FieldRef::TIME {
        return Err(QueryError::InvalidRequest(
            "@time is the X of a time series, not a Y".into(),
        ));
    }
    Ok(&enc.field)
}

/// The window to evaluate the keep set over for `req` (ruling R-M2-15): the effective window,
/// widened on both sides by the largest `|t_ns - stamp_ns|` of the rows of the series that run
/// on stamps (as far as their stamp is in the window), and of the rows of the default base
/// entry when it runs on stamps (the base of the export's frame, M2.6). Rows are windowed on the
/// plotted time (the stamp) but the keep set is in receive time, so a row near a window edge can
/// have its receive time outside the window and would lose its keep interval. Without
/// `use_stamp` the window itself.
pub(crate) fn keep_window(ctx: &Ctx, req: &QueryRequest) -> Result<Interval, QueryError> {
    let window = effective_window(req)?;
    let enc = &req.view.encodings;
    let stamp_all = x_uses_stamp(&req.view);
    let mut margin = 0i64;
    // The base runs on stamps with an @time X on stamps or a use_stamp encoding of one of its
    // fields (as `build_frame` decides). A base without stamps adds nothing here; the frame
    // reports NoStamp.
    if let Some(base) = req.view.default_base_entry(ctx.schema) {
        let has_stamp = ctx
            .schema
            .topics
            .iter()
            .any(|t| t.entry == base && t.has_stamp);
        let prefix = format!("{base}.");
        let base_on_stamps = stamp_all
            || enc
                .x
                .iter()
                .chain(&enc.y)
                .chain(&enc.color)
                .chain(&enc.size)
                .chain(&enc.split)
                .chain(&enc.tooltip)
                .any(|e| e.use_stamp && e.field.starts_with(&prefix));
        if has_stamp && base_on_stamps {
            let sql = format!(
                "SELECT coalesce(max(abs(\"t_ns\" - \"stamp_ns\")), 0) FROM {} \
                 WHERE \"stamp_ns\" >= {} AND \"stamp_ns\" < {}",
                ident(&base),
                window.t0_ns,
                window.t1_ns
            );
            let m: i64 = ctx.conn.query_row(&sql, [], |r| r.get(0))?;
            margin = margin.max(m);
        }
    }
    for y in enc.y.iter().chain(&enc.tooltip) {
        if !(y.use_stamp || stamp_all) {
            continue;
        }
        let rf = resolve(ctx, y_field(y)?)?;
        let source = Source::of(&[&rf], true)?;
        let t = source.time(&rf, true)?;
        let sql = format!(
            "SELECT coalesce(max(abs({BASE}.\"t_ns\" - {t})), 0) FROM {} \
             WHERE {t} >= {} AND {t} < {}",
            source.from_sql, window.t0_ns, window.t1_ns
        );
        let m: i64 = ctx.conn.query_row(&sql, [], |r| r.get(0))?;
        margin = margin.max(m);
    }
    Ok(Interval {
        t0_ns: window.t0_ns.saturating_sub(margin),
        t1_ns: window.t1_ns.saturating_add(margin),
    })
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
    let stamp_all = x_uses_stamp(&req.view);
    // Not clipped to the window: rows are windowed on the plotted time, the keep set is in receive
    // time (see `keep_window`).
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
    for (group, binning) in &groups {
        let out = run_group(ctx, group, window, keep.as_deref(), budget, *binning)?;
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
        (meta::BUCKET_NS, bucket_ns.unwrap_or(0).to_string()),
        (
            meta::NULL_STAMP_ROWS,
            serde_json::to_string(&null_stamps).unwrap_or_else(|_| "{}".to_string()),
        ),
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
