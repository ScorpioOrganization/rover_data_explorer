//! Point results of Map2d and Scatter (M3.3): one row per base sample with an X and a Y, cut into
//! segments where the line must break. See docs/query/points.md.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use arrow::array::{Array, ArrayRef, AsArray, Float64Array, Int64Array, StringArray, UInt32Array};
use arrow::compute::cast;
use arrow::datatypes::{DataType, Field, Float64Type, Int64Type, Schema};
use arrow::record_batch::RecordBatch;
use rde_model::{AlignMethod, ColumnType, Encoding, FieldRef, Interval, QueryRequest, ViewSpec};

use crate::align::tolerance_ns;
use crate::fields::ResolvedField;
use crate::frame::{Frame, Source, build_frame};
use crate::result::{count, query_batch, result_metadata};
use crate::run::{effective_window, kind_name};
use crate::session::{Ctx, ident};
use crate::timeseries::null_stamp_sql;
use crate::{QueryError, hold, intervals, meta};

/// The points of `req` with the keep set `keep` (None: no Only/Exclude condition).
pub(crate) fn points(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    let window = effective_window(req)?;
    // A point has one Y: the others must not decide the base topic.
    let mut spec = req.view.clone();
    spec.encodings.y.truncate(1);
    let e = &spec.encodings;
    let (Some(x), Some(y)) = (&e.x, e.y.first()) else {
        return Err(QueryError::InvalidRequest("x_and_y_required".into()));
    };
    let mut fields: Vec<String> = Vec::new();
    for enc in [Some(x), Some(y), e.color.as_ref(), e.size.as_ref()]
        .into_iter()
        .flatten()
    {
        if enc.field != FieldRef::TIME && !fields.contains(&enc.field) {
            fields.push(enc.field.clone());
        }
    }
    let frame = build_frame(ctx, &spec, &fields, window)?;
    for column in &frame.columns {
        check_number(&column.field)?;
    }
    let rows = query_batch(ctx, &frame.sql, HashMap::new())?;
    let n = rows.num_rows();

    let t_ns = int64(&rows, "t_ns")?;
    let rt_ns = int64(&rows, "rt_ns")?;
    let value = |enc: Option<&Encoding>| -> Result<Vec<Option<f64>>, QueryError> {
        match enc {
            None => Ok(vec![None; n]),
            Some(enc) if enc.field == FieldRef::TIME => {
                Ok(t_ns.iter().map(|t| t.map(|t| t as f64)).collect())
            }
            Some(enc) => {
                let name = frame
                    .columns
                    .iter()
                    .find(|c| c.field.field == enc.field)
                    .map_or("", |c| c.name.as_str());
                numbers(&rows, name)
            }
        }
    };
    let x = value(Some(x))?;
    let y = value(Some(y))?;
    let color = value(e.color.as_ref())?;
    let size = value(e.size.as_ref())?;
    let parent = match rows.column_by_name("parent_row") {
        Some(_) => Some(int64(&rows, "parent_row")?),
        None => None,
    };

    let keep = keep.map(|k| intervals::normalize(k.to_vec()));
    let hold_ns = ctx
        .schema
        .topics
        .iter()
        .find(|t| t.entry == frame.base_entry)
        .and_then(|t| hold::hold_ns(&t.timing));
    let silences = silences(ctx, &spec, &frame, window)?;
    // The keep interval a receive time lies in.
    let interval = |rt: i64| keep.as_ref().map(|k| k.partition_point(|i| i.t1_ns <= rt));
    let mut after_conditions = 0u64;
    let mut kept: Vec<(usize, u32)> = Vec::new();
    let mut segment = 0u32;
    // A row was dropped since the last kept one.
    let mut dropped = false;
    for i in 0..n {
        if let Some(keep) = &keep
            && !intervals::contains(keep, rt_ns.value(i))
        {
            dropped = true;
            continue;
        }
        after_conditions += 1;
        if x[i].is_none() || y[i].is_none() {
            dropped = true;
            continue;
        }
        if let Some(&(previous, _)) = kept.last() {
            let silent =
                hold_ns.is_some_and(|h| t_ns.value(i).saturating_sub(t_ns.value(previous)) > h);
            let other_message = parent
                .as_ref()
                .is_some_and(|p| p.value(i) != p.value(previous));
            let (from, to) = (t_ns.value(previous), t_ns.value(i));
            let position_silent = silences
                .get(silences.partition_point(|s| *s < from))
                .is_some_and(|s| *s < to);
            // Excluded time lies between the two, with or without a row in it.
            let excluded = interval(rt_ns.value(previous)) != interval(rt_ns.value(i));
            if dropped || silent || position_silent || excluded || other_message {
                segment += 1;
            }
        }
        dropped = false;
        kept.push((i, segment));
    }
    let total = kept.len();
    let max = usize::try_from(ctx.opts.max_points_2d)
        .unwrap_or(usize::MAX)
        .max(1);
    let downsampled = total > max;
    if downsampled {
        thin(&mut kept, total.div_ceil(max));
    }

    let split = split_labels(&rows, &frame, kept.iter().map(|&(i, _)| i))?;

    let unmatched = unmatched(&rows, &frame);
    let metadata = result_metadata(
        &kind_name(spec.kind),
        &frame.base_entry,
        n as u64,
        after_conditions,
        &[
            (meta::DOWNSAMPLED, downsampled.to_string()),
            (
                meta::UNMATCHED_SERIES,
                serde_json::json!(unmatched).to_string(),
            ),
            (
                meta::NULL_STAMP_ROWS,
                serde_json::json!(null_stamp_rows(ctx, &frame, window)?).to_string(),
            ),
            (meta::TOTAL_ROWS, total.to_string()),
        ],
    );
    let pick = |values: &[Option<f64>]| -> ArrayRef {
        Arc::new(
            kept.iter()
                .map(|&(i, _)| values[i])
                .collect::<Float64Array>(),
        )
    };
    let columns: Vec<ArrayRef> = vec![
        pick(&x),
        pick(&y),
        pick(&color),
        pick(&size),
        Arc::new(split),
        Arc::new(
            kept.iter()
                .map(|&(i, _)| Some(t_ns.value(i)))
                .collect::<Int64Array>(),
        ),
        Arc::new(UInt32Array::from_iter_values(kept.iter().map(|&(_, s)| s))),
    ];
    let schema = Schema::new(vec![
        Field::new("x", DataType::Float64, false),
        Field::new("y", DataType::Float64, false),
        Field::new("color", DataType::Float64, true),
        Field::new("size", DataType::Float64, true),
        Field::new("split", DataType::Utf8, true),
        Field::new("t_ns", DataType::Int64, false),
        Field::new("segment", DataType::UInt32, false),
    ])
    .with_metadata(metadata);
    Ok(RecordBatch::try_new(Arc::new(schema), columns)?)
}

/// Where the path must break because a matched X or Y topic is silent for longer than its hold: a
/// time `s` per silence, sorted. The base rows up to `s` take a sample from before the silence, the
/// later ones a sample from after it. Without this a base of another topic (which has its own
/// hold, or none) would draw a line across the silence.
fn silences(
    ctx: &Ctx,
    spec: &ViewSpec,
    frame: &Frame,
    window: Interval,
) -> Result<Vec<i64>, QueryError> {
    let e = &spec.encodings;
    let align = spec.align.as_ref();
    // Nearest switches to the next sample after the middle, the other methods at that sample.
    let last_before = match align.map(|a| a.method) {
        Some(AlignMethod::Nearest) => "\"t\" + (\"next\" - \"t\") // 2",
        _ => "\"next\" - 1",
    };
    let mut entries: Vec<&str> = Vec::new();
    let mut out = Vec::new();
    for c in &frame.columns {
        let f = &c.field;
        let position = e.x.iter().chain(&e.y).any(|enc| enc.field == f.field);
        if !c.matched || !position || entries.contains(&f.entry.as_str()) {
            continue;
        }
        let Some(hold) = hold::hold_ns(&f.timing) else {
            continue;
        };
        entries.push(&f.entry);
        // A sample farther than the tolerance from the window matches no row of it.
        let margin = tolerance_ns(align, f).map_or(hold, |tol| tol.max(hold));
        let time = if frame.stamp_entries.contains(&f.entry) {
            "\"stamp_ns\""
        } else {
            "\"t_ns\""
        };
        let sql = format!(
            "SELECT {last_before} FROM (SELECT {time} AS \"t\", \
             lead({time}) OVER (ORDER BY {time}) AS \"next\" FROM {} \
             WHERE {time} >= {} AND {time} <= {}) WHERE \"next\" - \"t\" > {hold}",
            ident(&f.entry),
            window.t0_ns.saturating_sub(margin),
            window.t1_ns.saturating_add(margin)
        );
        let mut stmt = ctx.prepare(&sql)?;
        for s in stmt.query_map([], |r| r.get::<_, i64>(0))? {
            out.push(s?);
        }
    }
    out.sort_unstable();
    Ok(out)
}

/// Keeps every `k`-th row of each segment, from its first one, and its last row: a thinned line
/// still starts and ends where the full one does.
pub(crate) fn thin(kept: &mut Vec<(usize, u32)>, k: usize) {
    let mut out = Vec::with_capacity(kept.len() / k + 1);
    let mut in_segment = 0;
    for (j, &(row, segment)) in kept.iter().enumerate() {
        if j > 0 && kept[j - 1].1 != segment {
            in_segment = 0;
        }
        let last = kept.get(j + 1).is_none_or(|next| next.1 != segment);
        if in_segment % k == 0 || last {
            out.push((row, segment));
        }
        in_segment += 1;
    }
    *kept = out;
}

/// `InvalidRequest` when the values of `field` cannot be drawn on an axis or a scale.
pub(crate) fn check_number(field: &ResolvedField) -> Result<(), QueryError> {
    match field.ty {
        ColumnType::Float
        | ColumnType::Int
        | ColumnType::UInt
        | ColumnType::Enum
        | ColumnType::Bool => Ok(()),
        ColumnType::Text | ColumnType::FloatList | ColumnType::IntList | ColumnType::TextList => {
            Err(QueryError::InvalidRequest(format!(
                "{} is not a number (a list needs an index, [i])",
                field.field
            )))
        }
    }
}

pub(crate) fn column<'a>(rows: &'a RecordBatch, name: &str) -> Result<&'a ArrayRef, QueryError> {
    Ok(rows.column(rows.schema().index_of(name)?))
}

/// The column `name` as numbers; nan and inf are null in every result.
pub(crate) fn numbers(rows: &RecordBatch, name: &str) -> Result<Vec<Option<f64>>, QueryError> {
    let values = cast(column(rows, name)?, &DataType::Float64)?;
    Ok(values
        .as_primitive::<Float64Type>()
        .iter()
        .map(|v| v.filter(|v| v.is_finite()))
        .collect())
}

/// The matched fields without a value in any row, while the base has rows.
pub(crate) fn unmatched(rows: &RecordBatch, frame: &Frame) -> Vec<String> {
    let n = rows.num_rows();
    frame
        .columns
        .iter()
        .filter(|c| {
            c.matched
                && n > 0
                && rows
                    .column_by_name(&c.name)
                    .is_some_and(|values| values.null_count() == n)
        })
        .map(|c| c.field.field.clone())
        .collect()
}

/// The column `name` as Int64 (`parent_row` is unsigned in the table).
pub(crate) fn int64(rows: &RecordBatch, name: &str) -> Result<Int64Array, QueryError> {
    let values = cast(column(rows, name)?, &DataType::Int64)?;
    Ok(values.as_primitive::<Int64Type>().clone())
}

/// The text of the split value of each row of `picked`: the enum label, `true`/`false`, the text, or
/// the number; null without a split or without a value (an unmatched split).
pub(crate) fn split_labels(
    rows: &RecordBatch,
    frame: &Frame,
    picked: impl ExactSizeIterator<Item = usize>,
) -> Result<StringArray, QueryError> {
    let Some(split) = &frame.split else {
        return Ok(StringArray::new_null(picked.len()));
    };
    let text = cast(column(rows, "split")?, &DataType::Utf8)?;
    let text = text.as_string::<i32>();
    // The label by the text of the number: an enum column is an integer.
    let labels: HashMap<String, &str> = split
        .info
        .enum_labels
        .iter()
        .flatten()
        .map(|(value, label)| (value.to_string(), label.as_str()))
        .collect();
    Ok(picked
        .map(|i| {
            let t = text.is_valid(i).then(|| text.value(i))?;
            Some(labels.get(t).copied().unwrap_or(t))
        })
        .collect())
}

/// Field -> rows received in the window that are left out because the field runs on stamps and
/// their stamp is null (ruling R-M2-3); fields without such rows are not listed.
pub(crate) fn null_stamp_rows(
    ctx: &Ctx,
    frame: &Frame,
    window: Interval,
) -> Result<BTreeMap<String, u64>, QueryError> {
    let mut out = BTreeMap::new();
    let fields: Vec<&ResolvedField> = frame
        .columns
        .iter()
        .map(|c| &c.field)
        .chain(&frame.split)
        .collect();
    for field in &fields {
        if !frame.stamp_entries.contains(&field.entry) {
            continue;
        }
        let source = Source::of(&[field], true)?;
        let sql = null_stamp_sql(&source, &source.time(field, true)?, window);
        let rows = count(ctx, &sql)?;
        if rows > 0 {
            out.insert(field.field.clone(), rows);
        }
    }
    // A base topic that only gives the times: its rows count as @time.
    let base = &frame.base_entry;
    if frame.stamp_entries.contains(base) && fields.iter().all(|f| f.entry != *base) {
        let sql = format!(
            "SELECT count(*) FROM {} WHERE \"stamp_ns\" IS NULL AND \"t_ns\" >= {} AND \"t_ns\" < {}",
            ident(base),
            window.t0_ns,
            window.t1_ns
        );
        let rows = count(ctx, &sql)?;
        if rows > 0 {
            out.insert(FieldRef::TIME.to_string(), rows);
        }
    }
    Ok(out)
}
