//! The work a query does, counted (M3.28): topic reads of conditions and SQL statements.

use rde_model::{Align, AlignMethod, CondExpr, CondMode, CondOp, Condition, Encoding};
use rde_query::test_support::*;
use serde_json::json;

const CASE: &str = "drive_short_v3";

fn state_is(id: &str, label: &str) -> Condition {
    Condition {
        id: id.to_string(),
        expr: CondExpr::Compare {
            field: "autonomy_manager_state.state".to_string(),
            op: CondOp::Eq,
            value: json!(label),
        },
        min_duration_s: None,
        mode: CondMode::Highlight,
        enabled: true,
    }
}

#[test]
fn second_identical_condition_reads_no_topic() {
    let q = open_fixture(CASE);
    let window = win(&q, 0.0, 600.0);
    let before = q.condition_reads();
    let first = q
        .conditions(&[state_is("a", "HALT")], window)
        .expect("first");
    assert_eq!(q.condition_reads(), before + 1);
    // Another id and mode: the same expression, so the same intervals.
    let mut other = state_is("b", "HALT");
    other.mode = CondMode::Only;
    let second = q.conditions(&[other], window).expect("second");
    assert_eq!(q.condition_reads(), before + 1, "read again");
    assert_eq!(first[0].intervals, second[0].intervals);
    // Another value is another expression.
    q.conditions(&[state_is("c", "EXECUTE")], window)
        .expect("third");
    assert_eq!(q.condition_reads(), before + 2);
}

#[test]
fn condition_cache_is_shared_by_clones_and_keyed_by_min_duration() {
    let q = open_fixture(CASE);
    let window = win(&q, 0.0, 600.0);
    let clone = q.try_clone().expect("clone");
    let before = q.condition_reads();
    q.conditions(&[state_is("a", "FINISH")], window).expect("q");
    clone
        .conditions(&[state_is("a", "FINISH")], window)
        .expect("clone");
    assert_eq!(q.condition_reads(), before + 1);
    let mut longer = state_is("a", "FINISH");
    longer.min_duration_s = Some(5.0);
    clone.conditions(&[longer], window).expect("min duration");
    assert_eq!(q.condition_reads(), before + 2);
}

/// A time series of `fields` aligned on vesc1_current over the whole session.
fn aligned(q: &rde_query::SessionQuery, fields: &[&str]) -> rde_model::QueryRequest {
    let mut req = ts_request(fields, (0.0, 0.0), 1200);
    req.window = win(q, 0.0, 600.0);
    req.view.align = Some(Align {
        base: "vesc1_current".to_string(),
        method: AlignMethod::Previous,
        tolerance_s: None,
    });
    req
}

#[test]
fn aligned_time_series_runs_few_statements_per_series() {
    let q = open_fixture(CASE);
    let req = aligned(
        &q,
        &["vesc1_temperature.data", "robot_pose.pose.position.x"],
    );
    let before = q.statements_run();
    let batch = q.run(&req).expect("run");
    let run = q.statements_run() - before;
    assert!(!series(&batch, "vesc1_temperature.data").is_empty());
    // Per series: its counts, its samples next to the window (one statement), its rows. It was
    // 12 before M3.28.
    assert!(run <= 2 * 3, "{run} statements");
}

#[test]
fn split_by_another_topic_runs_few_statements() {
    let q = open_fixture(CASE);
    let mut req = aligned(&q, &["vesc1_current.data"]);
    req.view.encodings.split = Some(Encoding {
        field: "autonomy_manager_state.state".to_string(),
        ..enc("autonomy_manager_state.state")
    });
    let before = q.statements_run();
    let batch = q.run(&req).expect("run");
    let run = q.statements_run() - before;
    let splits = meta(&batch, "rde.rows_in_window");
    assert_ne!(splits, "0");
    // Counts, the samples next to the window (the own rows in one statement, then the frame at each
    // side), one row query per split. It was 10 for 3 series before M3.28.
    let names: std::collections::BTreeSet<String> =
        rde_query::test_support::col_str(&batch, "series")
            .into_iter()
            .flatten()
            .collect();
    assert!(
        run <= 1 + 3 + names.len() as u64,
        "{run} statements, {} series",
        names.len()
    );
}
