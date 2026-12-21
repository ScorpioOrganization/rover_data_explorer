//! Frames (one row per base sample in a window) and the SQL pieces shared by the query kinds.

use rde_model::{FieldRef, Interval, QueryRequest, ViewSpec};

use crate::QueryError;
use crate::align;
use crate::fields::{ResolvedField, resolve};
use crate::run::effective_window;
use crate::session::{Ctx, ident};

/// One row per base sample in the window.
#[derive(Debug, Clone)]
#[allow(dead_code)] // fields read by test_support, align (M2.3) and export (M2.6)
pub(crate) struct Frame {
    /// `SELECT t_ns, rt_ns, "c0", "c1", ... [, split] ... ORDER BY t_ns`; the split column is
    /// `"split"`. `t_ns` is the time of the base rows (the header stamp on a stamped topic),
    /// `rt_ns` their receive time, which conditions and the keep set use. A child table base
    /// adds `"parent_row"`, the message each row belongs to. An aligned frame adds `"k1"` and
    /// `"k2"`, the file order of the base rows, and with a split `"split_matched"`.
    pub sql: String,
    pub base_entry: String,
    pub columns: Vec<FrameColumn>,
    pub split: Option<ResolvedField>,
    /// The topics whose time is `stamp_ns`: their rows with a null stamp are left out.
    pub stamp_entries: Vec<String>,
}

#[derive(Debug, Clone)]
#[allow(dead_code)] // fields read by test_support, align (M2.3) and export (M2.6)
pub(crate) struct FrameColumn {
    /// `c<i>`.
    pub name: String,
    pub field: ResolvedField,
    /// The field comes from another topic than the base and is matched onto its times.
    pub matched: bool,
}

/// Alias of the base table in [`Source::from_sql`].
pub(crate) const BASE: &str = "b";
/// Alias of the main table joined to a child base table.
pub(crate) const MAIN: &str = "m";

/// The tables of one topic that a set of its fields needs: the base table (the main table, or
/// the one child table the fields use) as `b`, and the main table as `m` when a child base
/// needs main columns or the header stamp.
#[derive(Debug, Clone)]
pub(crate) struct Source {
    pub from_sql: String,
    /// The base table is a child table.
    pub child: bool,
}

impl Source {
    /// Table of `fields` (all of one topic); `need_stamp` joins the main table to a child base.
    pub(crate) fn of(fields: &[&ResolvedField], need_stamp: bool) -> Result<Self, QueryError> {
        let Some(first) = fields.first() else {
            return Err(QueryError::InvalidRequest("no fields".into()));
        };
        let mut child_table: Option<&str> = None;
        for f in fields.iter().filter(|f| f.child) {
            match child_table {
                Some(t) if t != f.table => {
                    return Err(QueryError::InvalidRequest(format!(
                        "fields of two child tables of {}: {t} and {}",
                        f.entry, f.table
                    )));
                }
                _ => child_table = Some(&f.table),
            }
        }
        Ok(match child_table {
            None => Source {
                from_sql: format!("{} AS {BASE}", ident(&first.entry)),
                child: false,
            },
            Some(table) => {
                let needs_main = need_stamp || fields.iter().any(|f| !f.child);
                let mut from_sql = format!("{} AS {BASE}", ident(table));
                if needs_main {
                    from_sql.push_str(&format!(
                        " JOIN {} AS {MAIN} ON {MAIN}.\"row\" = {BASE}.\"parent_row\"",
                        ident(&first.entry)
                    ));
                }
                Source {
                    from_sql,
                    child: true,
                }
            }
        })
    }

    /// The value of `field` in this source.
    pub(crate) fn column(&self, field: &ResolvedField) -> String {
        if self.child && !field.child {
            format!("{MAIN}.{}", field.column_sql)
        } else {
            format!("{BASE}.{}", field.column_sql)
        }
    }

    /// The time of a row: receive time, or the header stamp (of the main table) with
    /// `use_stamp`.
    pub(crate) fn time(
        &self,
        field: &ResolvedField,
        use_stamp: bool,
    ) -> Result<String, QueryError> {
        let column = time_column_sql(field, use_stamp)?;
        let table = if self.child && use_stamp { MAIN } else { BASE };
        Ok(format!("{table}.{}", ident(&column)))
    }

    /// Two columns that order rows of equal time in file order.
    pub(crate) fn order_keys(&self) -> [String; 2] {
        if self.child {
            [format!("{BASE}.\"parent_row\""), format!("{BASE}.\"idx\"")]
        } else {
            // The row again: a literal would be an ORDER BY position.
            [format!("{BASE}.\"row\""), format!("{BASE}.\"row\"")]
        }
    }
}

/// The time column of a field's topic: `t_ns`, or `stamp_ns` with `use_stamp` (`NoStamp` when
/// the topic has no stamp). A child table has no `stamp_ns`: [`Source`] reads it from the main
/// table.
pub(crate) fn time_column_sql(
    entry: &ResolvedField,
    use_stamp: bool,
) -> Result<String, QueryError> {
    if !use_stamp {
        return Ok("t_ns".to_string());
    }
    if !entry.has_stamp {
        return Err(QueryError::NoStamp(entry.entry.clone()));
    }
    Ok("stamp_ns".to_string())
}

/// A table `(t0, t1)` of the intervals as a subquery. The numbers are in two string literals, not
/// one expression each: a condition in the noise of a signal gives thousands of intervals, and
/// parsing and binding that many expressions took seconds.
fn intervals_sql(list: &[Interval]) -> String {
    let numbers = |of: fn(&Interval) -> i64| -> String {
        let texts: Vec<String> = list.iter().map(|i| of(i).to_string()).collect();
        format!("unnest(CAST('[{}]' AS BIGINT[]))", texts.join(","))
    };
    format!(
        "(SELECT {} AS t0, {} AS t1)",
        numbers(|i| i.t0_ns),
        numbers(|i| i.t1_ns)
    )
}

/// The join of rows with the keep set `list` (normalized) and the condition that keeps a row:
/// ` ASOF [LEFT] JOIN ... AS kk ON <time> >= kk.t0` finds the last interval that starts at or
/// before the row, which holds it when `<time> < kk.t1`. With `left` a row without such an
/// interval stays, with a null `kk`.
pub(crate) fn keep_join_sql(time: &str, list: &[Interval], left: bool) -> (String, String) {
    let join = if left { "ASOF LEFT JOIN" } else { "ASOF JOIN" };
    (
        format!(" {join} {} AS kk ON {time} >= kk.t0", intervals_sql(list)),
        format!("{time} < kk.t1"),
    )
}

/// Whether the view's X is `@time` with `use_stamp`. A time series then reads every Y and
/// tooltip series on its stamps; a frame (`build_frame`) switches only its base topic, see
/// `stamp_entries`.
pub(crate) fn x_uses_stamp(spec: &ViewSpec) -> bool {
    spec.encodings
        .x
        .as_ref()
        .is_some_and(|x| x.field == FieldRef::TIME && x.use_stamp)
}

/// The topics of `fields` that run on stamps: those with an encoding (X, Y, color, size, split,
/// tooltip) of one of their fields with `use_stamp`, and `base` when the X is `@time` with
/// `use_stamp`.
fn stamp_entries(spec: &ViewSpec, fields: &[&ResolvedField], base: &str) -> Vec<String> {
    let e = &spec.encodings;
    let mut out: Vec<String> = Vec::new();
    let mut add = |entry: &str| {
        if !out.iter().any(|o| o == entry) {
            out.push(entry.to_string());
        }
    };
    if x_uses_stamp(spec) {
        add(base);
    }
    for enc in
        e.x.iter()
            .chain(&e.y)
            .chain(&e.color)
            .chain(&e.size)
            .chain(&e.split)
            .chain(&e.tooltip)
            .filter(|enc| enc.use_stamp)
    {
        if let Some(f) = fields.iter().find(|f| f.field == enc.field) {
            add(&f.entry);
        }
    }
    out
}

/// One row per base sample in the window with a column per field (`@time` is skipped) and the
/// view's split field as `"split"`. Fields of one topic are read from its tables; fields of
/// several topics, or a base other than their topic, go through `align::aligned_frame` with
/// base `spec.align.base`, else `spec.default_base_entry(schema)`. A topic's time is its
/// `stamp_ns` when an encoding of one of its fields has `use_stamp`, and the base topic's also
/// when the X is `@time` with `use_stamp`.
pub(crate) fn build_frame(
    ctx: &Ctx,
    spec: &ViewSpec,
    fields: &[String],
    window: Interval,
) -> Result<Frame, QueryError> {
    window.check()?;
    let resolved: Vec<ResolvedField> = fields
        .iter()
        .filter(|f| f.as_str() != FieldRef::TIME)
        .map(|f| resolve(ctx, f))
        .collect::<Result<_, _>>()?;
    let split = match &spec.encodings.split {
        Some(s) if s.field != FieldRef::TIME => Some(resolve(ctx, &s.field)?),
        _ => None,
    };
    let all: Vec<&ResolvedField> = resolved.iter().chain(&split).collect();
    let mut entries: Vec<&str> = Vec::new();
    for f in &all {
        if !entries.contains(&f.entry.as_str()) {
            entries.push(&f.entry);
        }
    }
    let Some(&entry) = entries.first() else {
        return Err(QueryError::InvalidRequest("a frame needs a field".into()));
    };
    let explicit_base = spec.align.as_ref().map(|a| a.base.as_str());
    if entries.len() > 1 || explicit_base.is_some_and(|b| b != entry) {
        let base = explicit_base
            .map(str::to_string)
            .or_else(|| spec.default_base_entry(ctx.schema))
            .ok_or_else(|| QueryError::InvalidRequest("no base topic".into()))?;
        let stamps = stamp_entries(spec, &all, &base);
        return align::aligned_frame(
            ctx,
            &base,
            &resolved,
            split.as_ref(),
            spec.align.as_ref(),
            window,
            &stamps,
        );
    }

    let stamps = stamp_entries(spec, &all, entry);
    let use_stamp = !stamps.is_empty();
    let source = Source::of(&all, use_stamp)?;
    let t = source.time(all[0], use_stamp)?;
    let mut select = vec![
        format!("{t} AS \"t_ns\""),
        format!("{BASE}.\"t_ns\" AS \"rt_ns\""),
    ];
    let columns: Vec<FrameColumn> = resolved
        .iter()
        .enumerate()
        .map(|(i, f)| {
            let name = format!("c{i}");
            select.push(format!("{} AS {}", source.column(f), ident(&name)));
            FrameColumn {
                name,
                field: f.clone(),
                matched: false,
            }
        })
        .collect();
    if let Some(s) = &split {
        select.push(format!("{} AS \"split\"", source.column(s)));
    }
    if source.child {
        select.push(format!("{BASE}.\"parent_row\" AS \"parent_row\""));
    }
    let [k1, k2] = source.order_keys();
    let sql = format!(
        "SELECT {} FROM {} WHERE {t} >= {} AND {t} < {} ORDER BY {t}, {k1}, {k2}",
        select.join(", "),
        source.from_sql,
        window.t0_ns,
        window.t1_ns
    );
    Ok(Frame {
        sql,
        base_entry: entry.to_string(),
        columns,
        split,
        stamp_entries: stamps,
    })
}

/// The window to evaluate the keep set over for a view built on frames or series (rulings
/// R-M2-15, R-M2-19, R-M2-21): the effective window, widened on both sides by the largest
/// `|t_ns - stamp_ns|` of the topics that run on stamps (over their rows with the stamp in the
/// window). Rows are windowed on the plotted time (the stamp) but the keep set is in receive
/// time, so a row near a window edge can have its receive time outside the window and would lose
/// its keep interval. Without `use_stamp` the window itself.
///
/// A wider window than needed does no harm (rows are windowed on their own), so this takes every
/// topic of the view that can run on stamps. A topic without stamps adds nothing here; the
/// query itself reports `NoStamp` when it needs them (a time series does for every series, its
/// export only for the base topic), and `UnknownEntry` for an unknown one.
pub(crate) fn keep_window(ctx: &Ctx, req: &QueryRequest) -> Result<Interval, QueryError> {
    let window = effective_window(req)?;
    let spec = &req.view;
    let e = &spec.encodings;
    let on_stamps = x_uses_stamp(spec);
    let mut entries: Vec<String> =
        e.x.iter()
            .chain(&e.y)
            .chain(&e.color)
            .chain(&e.size)
            .chain(&e.split)
            .chain(&e.tooltip)
            .filter(|enc| enc.field != FieldRef::TIME && (enc.use_stamp || on_stamps))
            .filter_map(|enc| FieldRef::parse(&enc.field).ok())
            .map(|field| field.entry)
            .collect();
    if on_stamps {
        entries.extend(spec.align.as_ref().map(|a| a.base.clone()));
    }
    entries.sort();
    entries.dedup();
    // The largest latency of every such topic, in one statement.
    let parts: Vec<String> = ctx
        .schema
        .topics
        .iter()
        .filter(|topic| topic.has_stamp && entries.contains(&topic.entry))
        .map(|topic| {
            format!(
                "SELECT max(abs(\"t_ns\" - \"stamp_ns\")) AS m FROM {} \
                 WHERE \"stamp_ns\" >= {} AND \"stamp_ns\" < {}",
                ident(&topic.entry),
                window.t0_ns,
                window.t1_ns
            )
        })
        .collect();
    let margin: i64 = if parts.is_empty() {
        0
    } else {
        let sql = format!(
            "SELECT coalesce(max(m), 0) FROM ({})",
            parts.join(" UNION ALL ")
        );
        ctx.query_row(&sql, |r| r.get(0))?
    };
    Ok(Interval {
        t0_ns: window.t0_ns.saturating_sub(margin),
        t1_ns: window.t1_ns.saturating_add(margin),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sql_of_a_keep_set_has_the_same_syntax_for_any_length() {
        let list = |n: i64| -> Vec<Interval> {
            (0..n)
                .map(|i| Interval {
                    t0_ns: 10 * i,
                    t1_ns: 10 * i + 5,
                })
                .collect()
        };
        // Every number of the intervals is inside a string literal, which costs the SQL parser
        // nothing; an expression per interval made a query take seconds.
        let syntax = |n: i64| -> String {
            (intervals_sql(&list(n)).split('\'').step_by(2))
                .collect::<Vec<_>>()
                .join("'")
        };
        assert_eq!(syntax(1), syntax(5000));
        assert_eq!(syntax(0), syntax(5000));
    }
}
