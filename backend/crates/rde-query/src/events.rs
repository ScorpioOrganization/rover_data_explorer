//! The Events view kind, computed from the topics (M2.5; stub until then).

use arrow::record_batch::RecordBatch;
use rde_model::{Interval, QueryRequest};

use crate::QueryError;
use crate::session::Ctx;

pub(crate) fn events(
    _ctx: &Ctx,
    _req: &QueryRequest,
    _keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    Err(QueryError::Unsupported("events".into()))
}
