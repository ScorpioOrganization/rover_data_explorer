//! Samples and coverage per time bin of each topic.

use std::sync::Arc;

use arrow::array::{
    Array, ArrayRef, Float64Builder, Int64Array, StringBuilder, UInt32Builder, UInt64Builder,
};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use rde_model::Interval;

use crate::QueryError;
use crate::session::{Ctx, ident};
use crate::table::result_metadata;
use crate::{hold, intervals};

/// Most bins of one availability query.
pub(crate) const MAX_BINS: u32 = 4000;

/// Receive times of `entry` from the last sample before the window to the first one at or after
/// its end, ascending (file order for equal times).
fn times(ctx: &Ctx, entry: &str, window: Interval) -> Result<Vec<i64>, QueryError> {
    let table = ident(entry);
    let (w0, w1) = (window.t0_ns, window.t1_ns);
    let sql = format!(
        "SELECT \"t_ns\" FROM {table} \
         WHERE \"t_ns\" >= coalesce((SELECT max(\"t_ns\") FROM {table} WHERE \"t_ns\" < {w0}), {w0}) \
         AND \"t_ns\" <= coalesce((SELECT min(\"t_ns\") FROM {table} WHERE \"t_ns\" >= {w1}), {w1}) \
         ORDER BY \"t_ns\", \"row\""
    );
    let mut stmt = ctx.conn.prepare(&sql)?;
    let mut out = Vec::new();
    for batch in stmt.query_arrow([])? {
        let column = batch.column(0);
        let t = column
            .as_any()
            .downcast_ref::<Int64Array>()
            .ok_or_else(|| QueryError::Schema(format!("{entry}: t_ns is not Int64")))?;
        out.extend(t.iter().flatten());
    }
    Ok(out)
}

/// Start of bin `i` of `bins` over the window: `t0 + ceil(len * i / bins)`, so a time `t` is in
/// bin `floor((t - t0) * bins / len)`.
fn edge(window: Interval, bins: u32, i: u32) -> i64 {
    let len = i128::from(window.len_ns());
    let n = i128::from(bins);
    let off = (len * i128::from(i) + n - 1) / n;
    window.t0_ns + i64::try_from(off).unwrap_or(i64::MAX - window.t0_ns)
}

/// Per entry (in the given order) and bin: `entry`, `bin`, `count` (samples received in the
/// bin) and `covered` (share of the bin inside the samples' validity, sample and hold).
pub(crate) fn availability(
    ctx: &Ctx,
    entries: &[String],
    window: Interval,
    bins: u32,
) -> Result<RecordBatch, QueryError> {
    window.check()?;
    if !(1..=MAX_BINS).contains(&bins) {
        return Err(QueryError::InvalidRequest(format!(
            "bins {bins} outside 1..={MAX_BINS}"
        )));
    }
    let edges: Vec<i64> = (0..=bins).map(|i| edge(window, bins, i)).collect();
    let session_end = hold::session_end_ns(ctx.schema);
    let mut entry_col = StringBuilder::new();
    let mut bin_col = UInt32Builder::new();
    let mut count_col = UInt64Builder::new();
    let mut covered_col = Float64Builder::new();
    let mut rows_in_window = 0u64;
    for entry in entries {
        let topic = ctx
            .schema
            .topics
            .iter()
            .find(|t| &t.entry == entry)
            .ok_or_else(|| QueryError::UnknownEntry(entry.clone()))?;
        let t = times(ctx, entry, window)?;
        let ends = hold::sample_ends(&t, &topic.timing, session_end);
        let valid = intervals::clip(
            &intervals::normalize(
                t.iter()
                    .zip(&ends)
                    .map(|(&t0_ns, &t1_ns)| Interval { t0_ns, t1_ns })
                    .collect(),
            ),
            window,
        );
        let mut counts = vec![0u64; bins as usize];
        for &x in t.iter().filter(|&&x| x >= window.t0_ns && x < window.t1_ns) {
            // The bin whose edges hold x: the last edge at or below it.
            let b = edges.partition_point(|&e| e <= x) - 1;
            let last = counts.len() - 1;
            counts[b.min(last)] += 1;
            rows_in_window += 1;
        }
        // valid and the bins are both sorted: one sweep.
        let mut j = 0;
        for (i, count) in counts.iter().enumerate() {
            let (b0, b1) = (edges[i], edges[i + 1]);
            while j < valid.len() && valid[j].t1_ns <= b0 {
                j += 1;
            }
            let mut inside = 0i64;
            for v in valid[j..].iter().take_while(|v| v.t0_ns < b1) {
                inside += v.t1_ns.min(b1) - v.t0_ns.max(b0);
            }
            let covered = if b1 > b0 {
                inside as f64 / (b1 - b0) as f64
            } else {
                0.0
            };
            entry_col.append_value(entry);
            bin_col.append_value(u32::try_from(i).unwrap_or(u32::MAX));
            count_col.append_value(*count);
            covered_col.append_value(covered);
        }
    }
    let schema = Schema::new(vec![
        Field::new("entry", DataType::Utf8, false),
        Field::new("bin", DataType::UInt32, false),
        Field::new("count", DataType::UInt64, false),
        Field::new("covered", DataType::Float64, false),
    ])
    .with_metadata(result_metadata(
        "availability",
        "",
        rows_in_window,
        rows_in_window,
        &[],
    ));
    let columns: Vec<ArrayRef> = vec![
        Arc::new(entry_col.finish()),
        Arc::new(bin_col.finish()),
        Arc::new(count_col.finish()),
        Arc::new(covered_col.finish()),
    ];
    Ok(RecordBatch::try_new(Arc::new(schema), columns)?)
}
