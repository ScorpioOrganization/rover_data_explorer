//! Export of a view at full resolution (M2.6; stub until then).

use rde_model::{ExportFormat, QueryRequest};

use crate::QueryError;
use crate::session::Ctx;

pub(crate) fn export(
    _ctx: &Ctx,
    _req: &QueryRequest,
    _format: ExportFormat,
    _out: &mut dyn std::io::Write,
) -> Result<(), QueryError> {
    Err(QueryError::Unsupported("export".into()))
}
