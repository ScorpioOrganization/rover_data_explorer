//! Helpers every result kind shares: the result metadata, the output column of a field, running a
//! query into one batch, a count, and the schema entry of a topic.

use std::collections::HashMap;
use std::sync::Arc;

use arrow::record_batch::RecordBatch;
use rde_model::{ColumnType, TopicInfo};

use crate::QueryError;
use crate::meta;
use crate::session::{Ctx, ident};

/// Most split values of a view: a time series leaves the others out, bars and histograms put them
/// into one group.
pub(crate) const MAX_SPLITS: usize = 15;

/// The schema metadata every result carries (interfaces.md "Query result layouts") plus `extra`.
pub(crate) fn result_metadata(
    kind: &str,
    base_entry: &str,
    rows_in_window: u64,
    rows_after_conditions: u64,
    extra: &[(&str, String)],
) -> HashMap<String, String> {
    let mut m: HashMap<String, String> = [
        (meta::KIND, kind.to_string()),
        (meta::DOWNSAMPLED, "false".to_string()),
        (meta::BASE_ENTRY, base_entry.to_string()),
        (meta::ROWS_IN_WINDOW, rows_in_window.to_string()),
        (
            meta::ROWS_AFTER_CONDITIONS,
            rows_after_conditions.to_string(),
        ),
        (meta::UNMATCHED_SERIES, "[]".to_string()),
        (meta::BUCKET_NS, "0".to_string()),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v))
    .collect();
    for (k, v) in extra {
        m.insert((*k).to_string(), v.clone());
    }
    m
}

/// `expr AS "name"` for a result column of type `ty`; nan and inf (also in float lists) become
/// null, as in every result.
pub(crate) fn output_column_sql(expr: &str, ty: ColumnType, name: &str) -> String {
    let value = match ty {
        ColumnType::Float => format!("(CASE WHEN isfinite({expr}) THEN {expr} END)"),
        ColumnType::FloatList => {
            format!("list_transform({expr}, lambda x: CASE WHEN isfinite(x) THEN x END)")
        }
        _ => expr.to_string(),
    };
    format!("{value} AS {}", ident(name))
}

/// Runs `sql` and returns its rows as one batch with `metadata`.
pub(crate) fn query_batch(
    ctx: &Ctx,
    sql: &str,
    metadata: HashMap<String, String>,
) -> Result<RecordBatch, QueryError> {
    let mut stmt = ctx.prepare(sql)?;
    let arrow = stmt.query_arrow([])?;
    let schema = arrow.get_schema();
    let batches: Vec<RecordBatch> = arrow.collect();
    let batch = arrow::compute::concat_batches(&schema, &batches)?;
    let schema = Arc::new(schema.as_ref().clone().with_metadata(metadata));
    Ok(batch.with_schema(schema)?)
}

/// The single count of `sql`.
pub(crate) fn count(ctx: &Ctx, sql: &str) -> Result<u64, QueryError> {
    let n: i64 = ctx.query_row(sql, |r| r.get(0))?;
    Ok(u64::try_from(n).unwrap_or(0))
}

/// The schema entry of the topic `entry`, `UnknownEntry` when the session has none.
pub(crate) fn topic<'a>(ctx: &'a Ctx, entry: &str) -> Result<&'a TopicInfo, QueryError> {
    ctx.schema
        .topics
        .iter()
        .find(|t| t.entry == entry)
        .ok_or_else(|| QueryError::UnknownEntry(entry.to_string()))
}
