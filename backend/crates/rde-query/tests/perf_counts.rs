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
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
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
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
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

/// A stamped periodic topic `entry` with samples every second from 0 to 100 s, stamps 0.1 s early.
fn stamped(entry: &'static str) -> TopicSpec {
    let mut t = periodic(entry, 1.0);
    t.t_ns = (0..100).map(|i| at(f64::from(i))).collect();
    t.cols = vec![(
        "data",
        Col::F64((0..100).map(|i| Some(f64::from(i))).collect()),
    )];
    t.stamp_ns = Some(t.t_ns.iter().map(|t| t - 100_000_000).collect());
    t
}

/// A session of two stamped topics and the autonomy state (on change).
fn stamped_session() -> TestCache {
    let mut state = on_change("autonomy_manager_state");
    state.t_ns = vec![at(10.0), at(50.0)];
    state.cols = vec![(
        "state",
        Col::Enum(vec![Some(1), Some(2)], vec![(1, "EXECUTE"), (2, "HALT")]),
    )];
    build_session(
        100.0,
        vec![
            stamped("vesc1_current"),
            stamped("vesc1_temperature"),
            state,
        ],
        vec![],
    )
}

/// A time series of vesc1_current and vesc1_temperature on their stamps.
fn on_stamps() -> rde_model::QueryRequest {
    let mut req = ts_request(
        &["vesc1_current.data", "vesc1_temperature.data"],
        (20.0, 80.0),
        1200,
    );
    let mut x = enc("@time");
    x.use_stamp = true;
    req.view.encodings.x = Some(x);
    req
}

#[test]
fn highlight_conditions_read_no_stamp_margin() {
    let tc = stamped_session();
    let q = rde_query::SessionQuery::open(&tc.cache).expect("open");
    let mut req = on_stamps();
    let count = |req: &rde_model::QueryRequest| {
        let before = q.statements_run();
        q.run(req).expect("run");
        q.statements_run() - before
    };
    let plain = count(&req);
    // A highlight changes no row: no keep set, so no window widened by the stamp latency.
    req.conditions = vec![state_is("h", "HALT")];
    assert_eq!(count(&req), plain);
}

#[test]
fn the_stamp_margin_of_all_topics_is_read_in_one_statement() {
    let tc = stamped_session();
    let q = rde_query::SessionQuery::open(&tc.cache).expect("open");
    let mut req = on_stamps();
    let mut only = state_is("o", "EXECUTE");
    only.mode = CondMode::Only;
    req.conditions = vec![only];
    // warm the condition cache: its read is not counted below
    q.run(&req).expect("warm");
    let before = q.statements_run();
    q.run(&req).expect("run");
    let with_keep = q.statements_run() - before;
    req.conditions.clear();
    let before = q.statements_run();
    q.run(&req).expect("run");
    let plain = q.statements_run() - before;
    assert_eq!(
        with_keep,
        plain + 1,
        "{with_keep} with the keep set, {plain} without"
    );
}
