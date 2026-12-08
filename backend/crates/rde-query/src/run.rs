//! `SessionQuery::run`: validation, effective conditions, keep set and dispatch on the kind.

use arrow::record_batch::RecordBatch;
use rde_model::{Condition, Interval, QueryRequest, TimeScope, ViewKind};

use crate::session::Ctx;
use crate::{QueryError, align, conditions, events, table, timeseries};

/// The workspace conditions of the request (unless the view ignores them) and the view's own
/// filters, enabled ones only.
pub(crate) fn effective_conditions(req: &QueryRequest) -> Vec<Condition> {
    let workspace: &[Condition] = if req.view.ignore_workspace_conditions {
        &[]
    } else {
        &req.conditions
    };
    workspace
        .iter()
        .chain(&req.view.filters)
        .filter(|c| c.enabled)
        .cloned()
        .collect()
}

/// The window a view covers: its pinned interval, else the request's window. Both are checked
/// (intervals are not validated on deserialize).
pub(crate) fn effective_window(req: &QueryRequest) -> Result<Interval, QueryError> {
    req.window.check()?;
    match req.view.time {
        TimeScope::Global => Ok(req.window),
        TimeScope::Pinned(pinned) => {
            pinned.check()?;
            Ok(pinned)
        }
    }
}

/// The text of a kind as in JSON (`"summary"`).
pub(crate) fn kind_name(kind: ViewKind) -> String {
    serde_json::to_value(kind)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| format!("{kind:?}").to_lowercase())
}

/// Validates `req` (pixel width, tolerance, window) and returns the keep set of its effective
/// conditions (None: no condition). Shared by `run` and the export (M2.6).
pub(crate) fn checked_keep(
    ctx: &Ctx,
    req: &QueryRequest,
) -> Result<Option<Vec<Interval>>, QueryError> {
    req.validate()?;
    align::check_tolerance(req.view.align.as_ref())?;
    let window = effective_window(req)?;
    let conds = effective_conditions(req);
    // keep_intervals evaluates every effective Only/Exclude condition, so a bad one is an error,
    // never ignored silently.
    if conds.is_empty() {
        return Ok(None);
    }
    // A time series on stamps needs the keep set over a window widened by the stamp latency.
    let keep_window = match req.view.kind {
        ViewKind::TimeSeries => timeseries::keep_window(ctx, req)?,
        _ => window,
    };
    conditions::keep_intervals(ctx, &conds, keep_window)
}

pub(crate) fn run(ctx: &Ctx, req: &QueryRequest) -> Result<RecordBatch, QueryError> {
    let keep = checked_keep(ctx, req)?;
    let keep = keep.as_deref();
    match req.view.kind {
        ViewKind::TimeSeries => timeseries::timeseries(ctx, req, keep),
        ViewKind::Table => table::table(ctx, req, keep),
        ViewKind::Events => events::events(ctx, req, keep),
        other => Err(QueryError::Unsupported(format!(
            "{} arrives in M3",
            kind_name(other)
        ))),
    }
}
