//! Samples and coverage per time bin of each topic (M2.5; stub until then).

use arrow::record_batch::RecordBatch;
use rde_model::Interval;

use crate::QueryError;
use crate::session::Ctx;

pub(crate) fn availability(
    _ctx: &Ctx,
    _entries: &[String],
    _window: Interval,
    _bins: u32,
) -> Result<RecordBatch, QueryError> {
    Err(QueryError::Unsupported("availability".into()))
}
