//! Rows of `events.parquet` for the timeline (M2.5; stub until then).

use arrow::record_batch::RecordBatch;
use rde_model::Interval;

use crate::QueryError;
use crate::session::Ctx;

pub(crate) fn timeline_events(_ctx: &Ctx, _window: Interval) -> Result<RecordBatch, QueryError> {
    Err(QueryError::Unsupported("timeline_events".into()))
}
