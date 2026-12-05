//! Sample and hold: how long a sample of a topic stays valid (decision 0014).

use rde_model::{SessionSchema, TimingClass, TopicTiming};

/// `hold_s` in ns for a periodic topic; `None` (unbounded) for an on change topic, decided by
/// the class, never by the size of `hold_s` (M1 writes `(session_end - first_ns) / 1e9` there).
pub fn hold_ns(timing: &TopicTiming) -> Option<i64> {
    match timing.class {
        TimingClass::Periodic { .. } => Some((timing.hold_s * 1e9).round() as i64),
        TimingClass::OnChange => None,
    }
}

/// End of validity of each sample (times sorted ascending): periodic `min(next, t + hold,
/// session_end)`, on change `next`; the last sample's next is `session_end`. Duplicate times
/// give zero length intervals, so the later sample wins.
pub fn sample_ends(times: &[i64], timing: &TopicTiming, session_end_ns: i64) -> Vec<i64> {
    let hold = hold_ns(timing);
    times
        .iter()
        .enumerate()
        .map(|(i, &t)| {
            let next = times.get(i + 1).copied().unwrap_or(session_end_ns);
            match hold {
                Some(h) => next.min(t.saturating_add(h)).min(session_end_ns),
                None => next,
            }
        })
        .collect()
}

/// The exclusive end of the session: `schema.end_ns + 1`.
pub fn session_end_ns(schema: &SessionSchema) -> i64 {
    schema.end_ns + 1
}
