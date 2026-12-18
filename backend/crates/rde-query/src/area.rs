//! InArea conditions (M3.6): the time a position is inside a rectangle. See
//! docs/query/conditions-area.md.

use rde_model::Interval;

use crate::fields::{ResolvedField, resolve};
use crate::frame::{BASE, MAIN, Source};
use crate::points::check_number;
use crate::session::{Ctx, ident};
use crate::{QueryError, hold, intervals};

/// A checked area condition: two number fields of one topic and a finite rectangle.
pub(crate) struct Area {
    x: ResolvedField,
    y: ResolvedField,
    rect: [f64; 4],
}

/// Checks the fields and the rectangle (`x0, x1, y0, y1`) without reading a sample.
pub(crate) fn prepare(ctx: &Ctx, x: &str, y: &str, rect: [f64; 4]) -> Result<Area, QueryError> {
    let invalid = |text: &str| Err(QueryError::InvalidRequest(text.into()));
    let (x, y) = (resolve(ctx, x)?, resolve(ctx, y)?);
    if x.entry != y.entry {
        return invalid("area_fields_different_topics");
    }
    check_number(&x)?;
    check_number(&y)?;
    // two lists of the topic have no common rows
    Source::of(&[&x, &y], false)?;
    if rect.iter().any(|v| !v.is_finite()) {
        return invalid("area_bounds_not_finite");
    }
    Ok(Area { x, y, rect })
}

/// The intervals over the whole session in which the position lies in the rectangle (borders
/// included, its sides in any order), by sample and hold on receive times.
pub(crate) fn eval(ctx: &Ctx, area: &Area) -> Result<Vec<Interval>, QueryError> {
    ctx.shared
        .condition_reads
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let Area { x, y, rect } = area;
    let [x0, x1, y0, y1] = *rect;
    let source = Source::of(&[x, y], false)?;
    // A nan is above every number in DuckDB, so it is never below the upper bound.
    let within = |field, a: f64, b: f64| {
        format!(
            "CAST({} AS DOUBLE) BETWEEN CAST({:e} AS DOUBLE) AND CAST({:e} AS DOUBLE)",
            source.column(field),
            a.min(b),
            a.max(b)
        )
    };
    let inside = format!("{} AND {}", within(x, x0, x1), within(y, y0, y1));
    let sql = if source.child {
        // One sample per message, also for one without elements: it ends the one before it.
        format!(
            "SELECT {MAIN}.\"t_ns\", coalesce(e.\"inside\", false) FROM {} AS {MAIN} LEFT JOIN \
             (SELECT {BASE}.\"parent_row\" AS \"parent\", bool_or({inside}) AS \"inside\" \
             FROM {} GROUP BY {BASE}.\"parent_row\") AS e ON e.\"parent\" = {MAIN}.\"row\" \
             ORDER BY {MAIN}.\"t_ns\", {MAIN}.\"row\"",
            ident(&x.entry),
            source.from_sql
        )
    } else {
        format!(
            "SELECT {BASE}.\"t_ns\", coalesce({inside}, false) FROM {} \
             ORDER BY {BASE}.\"t_ns\", {BASE}.\"row\"",
            source.from_sql
        )
    };
    let mut stmt = ctx.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let (mut times, mut hits) = (Vec::new(), Vec::new());
    while let Some(row) = rows.next()? {
        times.push(row.get::<_, i64>(0)?);
        hits.push(row.get::<_, bool>(1)?);
    }
    let ends = hold::sample_ends(&times, &x.timing, hold::session_end_ns(ctx.schema));
    let inside = times
        .iter()
        .zip(&ends)
        .zip(&hits)
        .filter(|(_, hit)| **hit)
        .map(|((&t0_ns, &t1_ns), _)| Interval { t0_ns, t1_ns })
        .collect();
    Ok(intervals::normalize(inside))
}
