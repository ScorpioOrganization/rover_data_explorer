//! Summary: statistics per field (M3.5).

use arrow::record_batch::RecordBatch;
use rde_model::{Interval, QueryRequest};

use crate::QueryError;
use crate::run::kind_name;
use crate::session::Ctx;

pub(crate) fn summary(
    _ctx: &Ctx,
    req: &QueryRequest,
    _keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    Err(QueryError::Unsupported(format!(
        "{} arrives in M3.5",
        kind_name(req.view.kind)
    )))
}
