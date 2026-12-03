//! Topic notes of the Flattener (`TopicNote` codes the UI translates as `topics.note.<code>`).

use rde_schema::ResolvedBy;
use serde_json::json;

use super::child::Counters;
use crate::schema::TopicNote;

/// Resolution of the receive time `t_ns` in milliseconds, as the recorder samples it.
const RECEIVE_TIME_RESOLUTION_MS: u32 = 100;

/// Paths an `extra_fields` note lists at most (the first ones in sorted order); `path_count`
/// says how many there were.
const MAX_EXTRA_PATHS: usize = 20;

fn note(code: &str, params: serde_json::Value) -> TopicNote {
    TopicNote {
        code: code.to_string(),
        params,
    }
}

/// The notes of a topic: the receive time resolution first, then how the type was found, then
/// what went wrong with values.
pub(crate) fn topic_notes(
    how: ResolvedBy,
    full_type: Option<&str>,
    inferred: bool,
    counters: &Counters,
    infer_rows: usize,
) -> Vec<TopicNote> {
    let mut notes = vec![note(
        "receive_time_resolution",
        json!({ "resolution_ms": RECEIVE_TIME_RESOLUTION_MS }),
    )];
    if inferred {
        notes.push(note("type_inferred", json!({})));
    } else if how == ResolvedBy::FieldSet {
        notes.push(note("type_by_field_set", json!({ "full_type": full_type })));
    }
    if counters.recorder_failed > 0 {
        notes.push(note(
            "recorder_deserialization_failed",
            json!({ "count": counters.recorder_failed }),
        ));
    }
    if counters.did_not_fit > 0 {
        notes.push(note(
            "value_did_not_fit",
            json!({ "count": counters.did_not_fit }),
        ));
    }
    if !counters.extra.is_empty() {
        let paths: Vec<&String> = counters.extra.iter().take(MAX_EXTRA_PATHS).collect();
        notes.push(note(
            "extra_fields",
            json!({
                "paths": paths,
                "path_count": counters.extra.len(),
                "count": counters.extra_records,
            }),
        ));
    }
    for (path, count) in &counters.late {
        notes.push(note(
            "late_field_not_stored",
            json!({ "path": path, "count": count, "infer_rows": infer_rows }),
        ));
    }
    notes
}
