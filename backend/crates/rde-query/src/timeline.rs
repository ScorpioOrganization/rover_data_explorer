//! Rows of `events.parquet` for the timeline.

use arrow::array::{Int64Builder, StringBuilder};
use arrow::record_batch::RecordBatch;
use rde_model::Interval;

use crate::QueryError;
use crate::events::events_batch;
use crate::session::{Ctx, events_view};
use crate::table::result_metadata;

/// Rows of `events.parquet` that overlap the window (`t1_ns > t0` and `t0_ns < t1`; markers
/// with `t0_ns == t1_ns` inside it), in the Events layout ordered by `t0_ns`. The lane is
/// `<kind>:<field>`, `<kind>:<field>@<element>` for an element of a list, or `<kind>:<entry>`
/// when the field is null or empty; label and value as stored. A session without the file has none.
pub(crate) fn timeline_events(ctx: &Ctx, window: Interval) -> Result<RecordBatch, QueryError> {
    window.check()?;
    let (w0, w1) = (window.t0_ns, window.t1_ns);
    let sql = format!(
        "SELECT \"kind\" || ':' || CASE WHEN coalesce(\"field\", '') = '' THEN \"entry\" ELSE \"field\" END \
         || coalesce('@' || \"element\", ''), \
         \"t0_ns\", \"t1_ns\", \"label\", \"value\" FROM {} \
         WHERE (\"t1_ns\" > {w0} AND \"t0_ns\" < {w1}) \
         OR (\"t0_ns\" = \"t1_ns\" AND \"t0_ns\" >= {w0} AND \"t0_ns\" < {w1}) \
         ORDER BY \"t0_ns\", \"t1_ns\", 1",
        events_view()
    );
    let mut stmt = ctx.conn.prepare(&sql)?;
    let mut lane = StringBuilder::new();
    let mut t0 = Int64Builder::new();
    let mut t1 = Int64Builder::new();
    let mut label = StringBuilder::new();
    let mut value = Int64Builder::new();
    let mut n = 0u64;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        lane.append_value(row.get::<_, String>(0)?);
        t0.append_value(row.get(1)?);
        t1.append_value(row.get(2)?);
        label.append_value(row.get::<_, String>(3)?);
        value.append_option(row.get::<_, Option<i64>>(4)?);
        n += 1;
    }
    events_batch(
        lane,
        t0,
        t1,
        label,
        value,
        result_metadata("events", "", n, n, &[]),
    )
}
