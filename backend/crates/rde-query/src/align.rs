//! Alignment of fields of several topics onto a base topic's times (M2.3; stub until then).

use rde_model::{Align, Interval};

use crate::QueryError;
use crate::fields::ResolvedField;
use crate::frame::Frame;
use crate::session::Ctx;

/// Frame at the base topic's times; fields of other topics matched by method within tolerance.
/// `fields` are the frame's fields, followed by the split field when the view has one.
pub(crate) fn aligned_frame(
    _ctx: &Ctx,
    _base: &str,
    _fields: &[ResolvedField],
    _align: Option<&Align>,
    _window: Interval,
) -> Result<Frame, QueryError> {
    Err(QueryError::Unsupported("multi-topic alignment".into()))
}
