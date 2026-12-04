//! Raw records of a topic and the value tree of one record (M2.5; stub until then).

use arrow::record_batch::RecordBatch;
use rde_model::{Interval, RecordTree};

use crate::QueryError;
use crate::session::Ctx;

pub(crate) fn records(
    _ctx: &Ctx,
    _entry: &str,
    _window: Interval,
    _limit: u32,
    _offset: u32,
) -> Result<RecordBatch, QueryError> {
    Err(QueryError::Unsupported("records".into()))
}

pub(crate) fn record_tree(_ctx: &Ctx, _entry: &str, _row: u64) -> Result<RecordTree, QueryError> {
    Err(QueryError::Unsupported("record_tree".into()))
}
