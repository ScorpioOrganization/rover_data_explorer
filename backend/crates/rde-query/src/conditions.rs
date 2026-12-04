//! Conditions with sample and hold (M2.4; stub until then).

use rde_model::{Condition, ConditionResult, Interval};

use crate::QueryError;
use crate::session::Ctx;

/// One entry per enabled condition, then "@keep" and "@highlight".
pub(crate) fn conditions(
    _ctx: &Ctx,
    _conds: &[Condition],
    _window: Interval,
) -> Result<Vec<ConditionResult>, QueryError> {
    Err(QueryError::Unsupported("conditions".into()))
}

/// The keep set of `conds` inside `window`: None when no enabled Only/Exclude condition.
pub(crate) fn keep_intervals(
    _ctx: &Ctx,
    _conds: &[Condition],
    _window: Interval,
) -> Result<Option<Vec<Interval>>, QueryError> {
    Err(QueryError::Unsupported("conditions".into()))
}
