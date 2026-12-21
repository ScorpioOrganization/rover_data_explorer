//! Alignment of fields of several topics onto a base topic's times.
//!
//! The frame has one row per base sample in the window. Fields of the base topic keep their own
//! values; a field of another topic gets the value of a sample of its topic picked by the align
//! method within the tolerance, else null (never a sample from outside the tolerance). DuckDB
//! `ASOF LEFT JOIN`s find the previous (`>=`) and the next (`<=`) sample, a `CASE` on the
//! distance nulls what is outside the tolerance. The split field is categorical: it always
//! aligns with `previous`, whatever the method (ruling R-M2-14), so it never gets a value no
//! sample had. With a bounded tolerance a matched topic is read only from `t0 - tol` (and up to
//! `t1 + tol` when the next sample is needed); with an unbounded one it is read whole.

use rde_model::{Align, AlignMethod, ColumnType, Interval, TopicInfo};

use crate::QueryError;
use crate::fields::ResolvedField;
use crate::frame::{BASE, Frame, FrameColumn, MAIN, Source};
use crate::hold;
use crate::result::topic;
use crate::session::{Ctx, ident};

/// Tolerance in ns for a matched field: align.tolerance_s if set, else its topic's hold (None =
/// unbounded).
pub(crate) fn tolerance_ns(align: Option<&Align>, matched: &ResolvedField) -> Option<i64> {
    match align.and_then(|a| a.tolerance_s) {
        Some(s) => Some((s * 1e9).round() as i64),
        None => hold::hold_ns(&matched.timing),
    }
}

/// `InvalidRequest` when `align.tolerance_s` is negative or NaN.
pub(crate) fn check_tolerance(align: Option<&Align>) -> Result<(), QueryError> {
    match align.and_then(|a| a.tolerance_s) {
        Some(s) if s.is_nan() || s < 0.0 => Err(QueryError::InvalidRequest(format!(
            "align tolerance_s {s}: a tolerance is a number >= 0"
        ))),
        _ => Ok(()),
    }
}

/// Alias of the base rows in the frame query.
const BT: &str = "bt";

/// Whether linear interpolation applies to values of `ty`; other types use `previous`.
fn interpolates(ty: ColumnType) -> bool {
    matches!(ty, ColumnType::Float | ColumnType::Int | ColumnType::UInt)
}

/// The time column of `topic`: `stamp_ns` when it runs on stamps, else `t_ns`.
fn time_name(topic: &TopicInfo, use_stamp: bool) -> Result<&'static str, QueryError> {
    if !use_stamp {
        return Ok("t_ns");
    }
    if !topic.has_stamp {
        return Err(QueryError::NoStamp(topic.entry.clone()));
    }
    Ok("stamp_ns")
}

/// ` AND <distance> <= tol` when the tolerance is bounded, else nothing (inclusive boundary).
fn within(distance: &str, tol: Option<i64>) -> String {
    match tol {
        Some(tol) => format!(" AND ({distance}) <= {tol}"),
        None => String::new(),
    }
}

/// Whether `matched_value` of a field of type `ty` reads the next sample under `method`.
fn uses_next(method: AlignMethod, ty: ColumnType) -> bool {
    match method {
        AlignMethod::Previous => false,
        AlignMethod::Nearest => true,
        AlignMethod::Linear => interpolates(ty),
    }
}

/// Whether `field` is an angle that jumps from pi to -pi: the derived yaw, pitch and roll. A
/// recorded angle (of a joint, for example) may count on beyond pi.
fn is_wrapped_angle(field: &ResolvedField) -> bool {
    field.info.derived && field.info.unit.as_deref() == Some("rad")
}

/// The angle `x` in rad moved by whole turns to -pi to pi; unchanged when it is there already.
fn wrapped(x: &str) -> String {
    format!("(({x}) - 2 * pi() * round(({x}) / (2 * pi())))")
}

/// The matched value of column `v` of matched topic `j` at the base time; `linear` turns an
/// `angle` the short way.
fn matched_value(
    j: usize,
    v: &str,
    ty: ColumnType,
    method: AlignMethod,
    tol: Option<i64>,
    angle: bool,
) -> String {
    let (p, n) = (format!("p{j}"), format!("n{j}"));
    let dp = format!("{BT}.\"t_ns\" - {p}.\"t\"");
    let dn = format!("{n}.\"t\" - {BT}.\"t_ns\"");
    let previous = format!(
        "CASE WHEN {p}.\"t\" IS NOT NULL{} THEN {p}.{v} END",
        within(&dp, tol)
    );
    match method {
        AlignMethod::Previous => previous,
        AlignMethod::Linear if !interpolates(ty) => previous,
        // Ties (dp == dn) take the earlier sample.
        AlignMethod::Nearest => format!(
            "CASE WHEN {p}.\"t\" IS NOT NULL{} AND ({n}.\"t\" IS NULL OR ({dp}) <= ({dn})) \
             THEN {p}.{v} WHEN {n}.\"t\" IS NOT NULL{} THEN {n}.{v} END",
            within(&dp, tol),
            within(&dn, tol)
        ),
        AlignMethod::Linear => {
            let pv = format!("CAST({p}.{v} AS DOUBLE)");
            let nv = format!("CAST({n}.{v} AS DOUBLE)");
            let mut change = format!("({nv} - {pv})");
            if angle {
                change = wrapped(&change);
            }
            let mut value = format!(
                "{pv} + {change} * CAST({dp} AS DOUBLE) / CAST({n}.\"t\" - {p}.\"t\" AS DOUBLE)"
            );
            if angle {
                value = wrapped(&value);
            }
            format!(
                "CASE WHEN {p}.\"t\" IS NOT NULL AND {n}.\"t\" IS NOT NULL{}{} THEN \
                 CASE WHEN {n}.\"t\" = {p}.\"t\" THEN {pv} ELSE {value} END END",
                within(&dp, tol),
                within(&dn, tol)
            )
        }
    }
}

/// The type of the matched value of a field of type `ty`: an interpolated integer is a float.
fn matched_type(method: AlignMethod, ty: ColumnType) -> ColumnType {
    match method {
        AlignMethod::Linear if interpolates(ty) => ColumnType::Float,
        _ => ty,
    }
}

/// Frame at the base topic's times; fields of other topics matched by method within tolerance.
/// `split` (the view's split field) becomes the `"split"` column, with `"split_matched"` (whether
/// a sample was found for it, also one without a value); `"k1"` and `"k2"` order rows of equal
/// time as in the base topic's file; `stamp_entries` are the topics
/// whose time is `stamp_ns` instead of `t_ns` (rows with a null stamp are left out). Fields of
/// child tables are allowed only of the base topic. The split of another topic is matched with
/// `previous` whatever `align.method` (R-M2-14). `InvalidRequest` for a negative or NaN
/// `align.tolerance_s`.
pub(crate) fn aligned_frame(
    ctx: &Ctx,
    base: &str,
    fields: &[ResolvedField],
    split: Option<&ResolvedField>,
    align: Option<&Align>,
    window: Interval,
    stamp_entries: &[String],
) -> Result<Frame, QueryError> {
    window.check()?;
    check_tolerance(align)?;
    let base_topic = topic(ctx, base)?;
    let all: Vec<&ResolvedField> = fields.iter().chain(split).collect();
    if all.iter().any(|f| f.entry != base && f.child) {
        return Err(QueryError::InvalidRequest(
            "child table fields need their topic as base".into(),
        ));
    }
    let method = align.map_or(AlignMethod::Previous, |a| a.method);
    let stamped = |entry: &str| stamp_entries.iter().any(|e| e == entry);

    // Base rows: the base table (main, or the one child table its fields use) in the window.
    let base_stamp = stamped(base);
    let base_fields: Vec<&ResolvedField> =
        all.iter().copied().filter(|f| f.entry == base).collect();
    let source = if base_fields.is_empty() {
        Source {
            from_sql: format!("{} AS {BASE}", ident(base)),
            child: false,
        }
    } else {
        Source::of(&base_fields, base_stamp)?
    };
    let time_table = if source.child && base_stamp {
        MAIN
    } else {
        BASE
    };
    let t = format!("{time_table}.{}", ident(time_name(base_topic, base_stamp)?));
    let [k1, k2] = source.order_keys();
    let mut base_select = vec![
        format!("{t} AS \"t_ns\""),
        format!("{BASE}.\"t_ns\" AS \"rt_ns\""),
        format!("{k1} AS \"k1\""),
        format!("{k2} AS \"k2\""),
    ];

    // Matched topics in the order of their first field, each with its value columns, the
    // largest tolerance of its fields (None: unbounded) and whether a field uses the next sample.
    let mut matched: Vec<(&str, Vec<String>, Option<i64>, bool)> = Vec::new();
    // Output expression of each field, the split last.
    let mut out: Vec<String> = Vec::new();
    // Whether the split found a sample; one of the base topic is in the row itself.
    let mut split_matched = "true".to_string();
    for (i, f) in all.iter().enumerate() {
        let name = ident(&format!("c{i}"));
        if f.entry == base {
            base_select.push(format!("{} AS {name}", source.column(f)));
            out.push(format!("{BT}.{name}"));
            continue;
        }
        let tol = tolerance_ns(align, f);
        let j = match matched.iter().position(|(e, _, _, _)| *e == f.entry) {
            Some(j) => j,
            None => {
                matched.push((&f.entry, Vec::new(), tol, false));
                matched.len() - 1
            }
        };
        // The split (last) is categorical: previous whatever the method (R-M2-14).
        let method = if i < fields.len() {
            method
        } else {
            AlignMethod::Previous
        };
        if i >= fields.len() {
            let distance = format!("{BT}.\"t_ns\" - p{j}.\"t\"");
            split_matched = format!(
                "coalesce(p{j}.\"t\" IS NOT NULL{}, false)",
                within(&distance, tol)
            );
        }
        let m = &mut matched[j];
        m.1.push(format!("{BASE}.{} AS {name}", f.column_sql));
        m.2 = m.2.zip(tol).map(|(a, b)| a.max(b));
        m.3 |= uses_next(method, f.ty);
        out.push(matched_value(
            j,
            &name,
            f.ty,
            method,
            tol,
            is_wrapped_angle(f),
        ));
    }

    let mut with = vec![format!(
        "{BT} AS (SELECT {} FROM {} WHERE {t} >= {} AND {t} < {})",
        base_select.join(", "),
        source.from_sql,
        window.t0_ns,
        window.t1_ns
    )];
    let mut joins = String::new();
    for (j, &(entry, ref columns, tol, needs_next)) in matched.iter().enumerate() {
        let tm = format!(
            "{BASE}.{}",
            ident(time_name(topic(ctx, entry)?, stamped(entry))?)
        );
        // Samples farther than the tolerance from the window can never match: a bounded
        // tolerance reads from t0 - tol, and up to t1 + tol when the next sample is needed.
        let mut bound = String::new();
        if let Some(tol) = tol {
            bound.push_str(&format!(
                " AND {tm} >= {}",
                window.t0_ns.saturating_sub(tol)
            ));
            if needs_next {
                bound.push_str(&format!(
                    " AND {tm} <= {}",
                    window.t1_ns.saturating_add(tol)
                ));
            }
        }
        // One sample per time: of duplicates the later row wins (as in sample and hold).
        with.push(format!(
            "m{j} AS (SELECT {tm} AS \"t\", {} FROM {} AS {BASE} WHERE {tm} IS NOT NULL{bound} \
             QUALIFY row_number() OVER (PARTITION BY {tm} ORDER BY {BASE}.\"row\" DESC) = 1)",
            columns.join(", "),
            ident(entry)
        ));
        joins.push_str(&format!(
            " ASOF LEFT JOIN m{j} AS p{j} ON {BT}.\"t_ns\" >= p{j}.\"t\""
        ));
        if needs_next {
            joins.push_str(&format!(
                " ASOF LEFT JOIN m{j} AS n{j} ON {BT}.\"t_ns\" <= n{j}.\"t\""
            ));
        }
    }

    let mut select = vec![
        format!("{BT}.\"t_ns\" AS \"t_ns\""),
        format!("{BT}.\"rt_ns\" AS \"rt_ns\""),
        format!("{BT}.\"k1\" AS \"k1\""),
        format!("{BT}.\"k2\" AS \"k2\""),
    ];
    if split.is_some() {
        select.push(format!("{split_matched} AS \"split_matched\""));
    }
    for (i, expr) in out.iter().enumerate() {
        let alias = if i < fields.len() {
            ident(&format!("c{i}"))
        } else {
            "\"split\"".to_string()
        };
        select.push(format!("{expr} AS {alias}"));
    }
    if source.child {
        select.push(format!("{BT}.\"k1\" AS \"parent_row\""));
    }
    let sql = format!(
        "WITH {} SELECT {} FROM {BT}{joins} ORDER BY {BT}.\"t_ns\", {BT}.\"k1\", {BT}.\"k2\"",
        with.join(", "),
        select.join(", ")
    );
    let columns = fields
        .iter()
        .enumerate()
        .map(|(i, f)| {
            let matched = f.entry != base;
            let mut field = f.clone();
            if matched {
                field.ty = matched_type(method, f.ty);
            }
            FrameColumn {
                name: format!("c{i}"),
                field,
                matched,
            }
        })
        .collect();
    Ok(Frame {
        sql,
        base_entry: base.to_string(),
        columns,
        split: split.cloned(),
        stamp_entries: stamp_entries.to_vec(),
    })
}
