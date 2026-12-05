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
use crate::session::{Ctx, literal};
use crate::{QueryError, hold, intervals, meta};

/// One output row of a series: time, value, bucket min and max (all null for a break). Samples
/// without a value (null, nan, inf) give no row in any mode; only breaks have a null value.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Row {
    t: i64,
    v: Option<f64>,
    lo: Option<f64>,
    hi: Option<f64>,
}

impl Row {
    fn gap(t: i64) -> Self {
        Row {
            t,
            v: None,
            lo: None,
            hi: None,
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
    /// `SELECT t, k1, k2, v, sk, s FROM ...` with the time, two order keys, the value as a
    /// finite DOUBLE or null, the split sort key and the split text.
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
        "SELECT {t} AS t, {k1} AS k1, {k2} AS k2, {v} AS v, {sk} AS sk, {s} AS s FROM {}",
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
        "SELECT f.\"t_ns\" AS t, 0 AS k1, 0 AS k2, {v} AS v, f.\"split\" AS sk, \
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
            "JOIN {} AS kk ON win.t >= kk.t0 AND win.t < kk.t1",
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
                "{with} SELECT bkt, {}, min(v), max(v) FROM (SELECT v, struct_pack(t := t, a := k1, b := k2) AS o, \
                 {} AS bkt FROM kept WHERE {filter} AND v IS NOT NULL) GROUP BY bkt ORDER BY bkt",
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
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            (rows, Mode::Binned { bin })
        } else if n <= budget {
            // Null values are left out (ruling R-M2-8): the row count stays at most `n`, and the
            // hold rule below breaks the line, as in downsampled mode.
            let sql = format!(
                "{with} SELECT t, v FROM kept WHERE {filter} AND v IS NOT NULL ORDER BY t, k1, k2"
            );
            let mut stmt = ctx.conn.prepare(&sql)?;
            let rows = stmt
                .query_map([], |r| {
                    let v: Option<f64> = r.get(1)?;
                    Ok(Row {
                        t: r.get(0)?,
                        v,
                        lo: v,
                        hi: v,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            (rows, Mode::Raw)
        } else {
            let buckets = i64::try_from((budget / 2).max(1)).unwrap_or(1);
            let width = (window.len_ns() + buckets - 1) / buckets;
            let width = width.max(1);
            bucket_ns = Some(width);
            let sql = format!(
                "{with} SELECT arg_min(t, o), arg_min(v, o), arg_max(t, o), arg_max(v, o), min(v), max(v) \
                 FROM (SELECT t, v, struct_pack(t := t, a := k1, b := k2) AS o, (t - ({})) // {width} AS bkt \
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
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            let mut rows = Vec::with_capacity(buckets.len() * 2);
            for (tf, vf, tl, vl, lo, hi) in buckets {
                rows.push(Row {
                    t: tf,
                    v: vf,
                    lo,
                    hi,
                });
                if tl != tf {
                    rows.push(Row {
                        t: tl,
                        v: vl,
                        lo,
                        hi,
                    });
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

/// Inserts a null row between two rows where the line must break: at the end of a keep
/// interval between them, or, for a periodic topic (`hold` set), where the hold of the earlier
/// row ends before the next (raw: `t + hold`; downsampled: only between buckets; binned: when
/// the bins are more than a bin and the hold apart, at the end of the earlier bin). With both,
/// the earlier position wins.
fn with_breaks(rows: Vec<Row>, mode: Mode, hold: Option<i64>, keep_ends: &[i64]) -> Vec<Row> {
    let mut out = Vec::with_capacity(rows.len());
    for (i, row) in rows.iter().enumerate() {
        if i > 0 {
            let p = rows[i - 1].t;
            let q = row.t;
            let keep_end = keep_ends
                .get(keep_ends.partition_point(|&e| e <= p))
                .copied()
                .filter(|&e| e < q);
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
    let keep: Option<Vec<Interval>> =
        keep.map(|k| intervals::clip(&intervals::normalize(k.to_vec()), window));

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
