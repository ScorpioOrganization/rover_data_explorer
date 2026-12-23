//! `SessionQuery::run`: validation, effective conditions, keep set and dispatch on the kind.

use arrow::record_batch::RecordBatch;
use rde_model::{Condition, Interval, QueryRequest, TimeScope, ViewKind};

use crate::conditions::Kept;
use crate::session::Ctx;
use crate::{
    QueryError, align, bins, conditions, events, frame, meta, points, summary, table, timeseries,
};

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
/// conditions, with those that failed. Shared by `run` and the export (M2.6).
pub(crate) fn checked_keep(ctx: &Ctx, req: &QueryRequest) -> Result<Kept, QueryError> {
    req.validate()?;
    align::check_tolerance(req.view.align.as_ref())?;
    let window = effective_window(req)?;
    let conds = effective_conditions(req);
    if conds.is_empty() {
        return Ok(Kept::default());
    }
    // A view on stamps needs the keep set over a window widened by the stamp latency; the other
    // kinds read receive times only. Highlight conditions alone make no keep set.
    let filters = conds
        .iter()
        .any(|c| c.enabled && c.mode != rde_model::CondMode::Highlight);
    let keep_window = match req.view.kind {
        _ if !filters => window,
        ViewKind::TimeSeries
        | ViewKind::Map2d
        | ViewKind::Scatter
        | ViewKind::Bar
        | ViewKind::Histogram => frame::keep_window(ctx, req)?,
        ViewKind::Table | ViewKind::Events | ViewKind::Summary | ViewKind::Scene3d => window,
    };
    conditions::keep_intervals(ctx, &conds, keep_window)
}

pub(crate) fn run(ctx: &Ctx, req: &QueryRequest) -> Result<RecordBatch, QueryError> {
    let kept = checked_keep(ctx, req)?;
    let mut batch = run_kind(ctx, req, kept.keep.as_deref())?;
    // A condition that failed was left out; the result says so instead of hiding it.
    let failed: Vec<&str> = kept.failed.iter().map(|f| f.id.as_str()).collect();
    batch.schema_metadata_mut().insert(
        meta::FAILED_CONDITIONS.to_string(),
        serde_json::json!(failed).to_string(),
    );
    Ok(batch)
}

fn run_kind(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    match req.view.kind {
        ViewKind::TimeSeries => timeseries::timeseries(ctx, req, keep),
        ViewKind::Table => table::table(ctx, req, keep),
        ViewKind::Events => events::events(ctx, req, keep),
        ViewKind::Map2d
        | ViewKind::Scatter
        | ViewKind::Bar
        | ViewKind::Histogram
        | ViewKind::Summary => two_d(ctx, req, keep),
        ViewKind::Scene3d => Err(QueryError::Unsupported(format!(
            "{} has no query, see /voxels and /scene",
            kind_name(req.view.kind)
        ))),
    }
}

/// The kinds whose whole result is one batch computed in memory, for `run` and the export: a
/// Map2d or Scatter with a bin on X or Y is binned, else it is points.
pub(crate) fn two_d(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    let enc = &req.view.encodings;
    match req.view.kind {
        ViewKind::Summary => summary::summary(ctx, req, keep),
        ViewKind::Map2d | ViewKind::Scatter
            if enc.x.iter().chain(enc.y.first()).all(|e| e.bin.is_none()) =>
        {
            points::points(ctx, req, keep)
        }
        _ => bins::bins(ctx, req, keep),
    }
}
