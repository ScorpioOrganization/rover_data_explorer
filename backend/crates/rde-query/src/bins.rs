//! Binned results: heatmap, Bar and Histogram (M3.4).

use arrow::record_batch::RecordBatch;
use rde_model::{Interval, QueryRequest};

use crate::QueryError;
use crate::run::kind_name;
use crate::session::Ctx;

pub(crate) fn bins(
    _ctx: &Ctx,
    req: &QueryRequest,
    _keep: Option<&[Interval]>,
) -> Result<RecordBatch, QueryError> {
    Err(QueryError::Unsupported(format!(
        "{} arrives in M3.4",
        kind_name(req.view.kind)
    )))
}
