//! The Table view kind: the rows of one topic (main table, or one child table) in the window.

use arrow::record_batch::RecordBatch;
use rde_model::{ColumnType, FieldInfo, FieldRef, Interval, QueryRequest};

use crate::QueryError;
use crate::fields::{ResolvedField, resolve};
use crate::frame::{BASE, Source, keep_join_sql};
use crate::result::{count, output_column_sql, query_batch, result_metadata, topic};
use crate::run::effective_window;
use crate::session::{Ctx, ident};
use crate::{intervals, meta};

/// The name of a field's result column: its Parquet column, or for a list element the FieldRef
/// path (`data[1]`).
fn column_name(rf: &ResolvedField) -> String {
    if rf.column_sql == ident(&rf.info.column) {
        rf.info.column.clone()
    } else {
        rf.field
            .strip_prefix(&format!("{}.", rf.entry))
            .unwrap_or(&rf.field)
            .to_string()
    }
}

/// The topic a Table without Y fields shows: the align base, else the view's default base
/// entry (color, x, size, split, tooltip).
fn topic_without_y(ctx: &Ctx, req: &QueryRequest) -> Result<String, QueryError> {
    req.view
        .align
        .as_ref()
        .map(|a| a.base.clone())
        .filter(|b| !b.is_empty())
        .or_else(|| req.view.default_base_entry(ctx.schema))
        .ok_or_else(|| QueryError::InvalidRequest("a table needs a topic".into()))
}

/// The Table of `req` with the keep set `keep`, capped at `opts.max_table_rows`.
pub(crate) fn table(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    let cap = u64::from(ctx.opts.max_table_rows);
    let plan = table_plan(ctx, req, keep, Some(cap), true)?;
    let rows_in_window = count(
        ctx,
        &format!(
            "SELECT count(*) FROM {} WHERE {}",
            plan.from_sql, plan.in_window
        ),
    )?;
    let total = if keep.is_some() {
        count(
            ctx,
            &format!(
                "SELECT count(*) FROM {}{} WHERE {}{}",
                plan.from_sql, plan.keep_join, plan.in_window, plan.keep_filter
            ),
        )?
    } else {
        rows_in_window
    };
    let metadata = result_metadata(
        "table",
        &plan.entry,
        rows_in_window,
        total,
        &[
            (meta::TRUNCATED, (total > cap).to_string()),
            (meta::TOTAL_ROWS, total.to_string()),
        ],
    );
    query_batch(ctx, &plan.sql, metadata)
}

/// The query of a Table and the parts its counts need.
pub(crate) struct TablePlan {
    /// The rows: lead columns, then the field columns, ordered, at most `cap` rows.
    pub sql: String,
    /// The topic shown.
    pub entry: String,
    /// The table(s) the rows come from (`b`, and `m` for a child table that needs main columns).
    pub from_sql: String,
    /// The window condition on `b."t_ns"`.
    pub in_window: String,
    /// The join with the keep set, or empty; it goes after `from_sql`.
    pub keep_join: String,
    /// ` AND ...` that leaves the rows of the keep set, or empty.
    pub keep_filter: String,
    /// Output column name and schema entry of every field column, in output order.
    pub columns: Vec<(String, FieldInfo)>,
}

/// The Table query of `req`: `t_ns, stamp_ns, row` (child table: `t_ns, parent_row, idx`), then
/// the Y columns in Y order (every main column without Y), rows with `t_ns` in the window and in
/// the keep set (receive time, ruling R-M2-15) ordered by `t_ns` and file order, at most `cap`
/// rows (None: no cap, for the export of M2.6). `finite_only` makes nan and inf null as in every
/// view result; the export keeps them.
pub(crate) fn table_plan(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
    cap: Option<u64>,
    finite_only: bool,
) -> Result<TablePlan, QueryError> {
    let column_sql = |expr: &str, ty: ColumnType, name: &str| {
        if finite_only {
            output_column_sql(expr, ty, name)
        } else {
            format!("{expr} AS {}", ident(name))
        }
    };
    let window = effective_window(req)?;
    let mut fields: Vec<ResolvedField> = Vec::new();
    for y in &req.view.encodings.y {
        if y.field == FieldRef::TIME || fields.iter().any(|f| f.field == y.field) {
            continue;
        }
        fields.push(resolve(ctx, &y.field)?);
    }
    if fields.windows(2).any(|w| w[0].entry != w[1].entry) {
        return Err(QueryError::InvalidRequest("a table shows one topic".into()));
    }

    let (entry, from_sql, lead, order, columns, infos) = if fields.is_empty() {
        let entry = topic_without_y(ctx, req)?;
        let topic = topic(ctx, &entry)?;
        let columns: Vec<String> = topic
            .fields
            .iter()
            .map(|f| column_sql(&format!("{BASE}.{}", ident(&f.column)), f.ty, &f.column))
            .collect();
        let infos: Vec<(String, FieldInfo)> = topic
            .fields
            .iter()
            .map(|f| (f.column.clone(), f.clone()))
            .collect();
        let from_sql = format!("{} AS {BASE}", ident(&entry));
        (
            entry,
            from_sql,
            ["t_ns", "stamp_ns", "row"],
            vec!["row"],
            columns,
            infos,
        )
    } else {
        let refs: Vec<&ResolvedField> = fields.iter().collect();
        let source = Source::of(&refs, false)?;
        let columns: Vec<String> = fields
            .iter()
            .map(|rf| column_sql(&source.column(rf), rf.ty, &column_name(rf)))
            .collect();
        // A list element is of the element type, not of the list's.
        let infos: Vec<(String, FieldInfo)> = fields
            .iter()
            .map(|rf| {
                (
                    column_name(rf),
                    FieldInfo {
                        ty: rf.ty,
                        ..rf.info.clone()
                    },
                )
            })
            .collect();
        let (lead, order) = if source.child {
            (["t_ns", "parent_row", "idx"], vec!["parent_row", "idx"])
        } else {
            (["t_ns", "stamp_ns", "row"], vec!["row"])
        };
        (
            fields[0].entry.clone(),
            source.from_sql,
            lead,
            order,
            columns,
            infos,
        )
    };

    let in_window = format!(
        "{BASE}.\"t_ns\" >= {} AND {BASE}.\"t_ns\" < {}",
        window.t0_ns, window.t1_ns
    );
    let (keep_join, keep_filter) = match keep {
        Some(k) => {
            let k = intervals::clip(&intervals::normalize(k.to_vec()), window);
            let (join, kept) = keep_join_sql(&format!("{BASE}.\"t_ns\""), &k, false);
            (join, format!(" AND {kept}"))
        }
        None => Default::default(),
    };
    let select: Vec<String> = lead
        .iter()
        .map(|c| format!("{BASE}.{} AS {}", ident(c), ident(c)))
        .chain(columns)
        .collect();
    let order: Vec<String> = std::iter::once("t_ns")
        .chain(order)
        .map(|c| format!("{BASE}.{}", ident(c)))
        .collect();
    let limit = cap.map_or_else(String::new, |n| format!(" LIMIT {n}"));
    let sql = format!(
        "SELECT {} FROM {from_sql}{keep_join} WHERE {in_window}{keep_filter} ORDER BY {}{limit}",
        select.join(", "),
        order.join(", ")
    );
    Ok(TablePlan {
        sql,
        entry,
        from_sql,
        in_window,
        keep_join,
        keep_filter,
        columns: infos,
    })
}
