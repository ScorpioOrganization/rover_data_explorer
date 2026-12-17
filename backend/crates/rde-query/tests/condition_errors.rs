//! A condition that cannot be evaluated fails alone (M3.24, ruling R-M2-25): the others keep
//! working and the result names it.

mod common;

use common::{map2d, req_with};
use rde_model::{
    CondExpr, CondMode, CondOp, Condition, ConditionResult, ExportFormat, KEEP_ID, QueryRequest,
    ViewKind,
};
use rde_query::SessionQuery;
use rde_query::test_support::{enc, meta, open_fixture, win};
use serde_json::{Value, json};

const FAILED: &str = "rde.failed_conditions";
const PX: &str = "robot_pose.pose.position.x";
const PY: &str = "robot_pose.pose.position.y";

fn cond(id: &str, field: &str, op: CondOp, value: Value, mode: CondMode) -> Condition {
    Condition {
        id: id.to_string(),
        expr: CondExpr::Compare {
            field: field.to_string(),
            op,
            value,
        },
        min_duration_s: None,
        mode,
        enabled: true,
    }
}

fn good() -> Condition {
    cond(
        "c_good",
        "ping_2_4_ghz.data",
        CondOp::Gt,
        json!(10),
        CondMode::Only,
    )
}

fn bad(mode: CondMode) -> Condition {
    cond("c_bad", "robot_pose.nope", CondOp::Gt, json!(1), mode)
}

fn session() -> SessionQuery {
    open_fixture("m3_pose_gap")
}

/// A view of `kind` with the Y fields `y` over the whole session.
fn request(q: &SessionQuery, kind: ViewKind, y: &[&str], conds: &[Condition]) -> QueryRequest {
    let mut spec = map2d(PX, PY, None, None);
    spec.kind = kind;
    spec.encodings.y = y.iter().map(|f| enc(f)).collect();
    if kind != ViewKind::Map2d {
        spec.encodings.x = None;
    }
    req_with(spec, win(q, 0.0, 180.0), conds.to_vec())
}

fn current(q: &SessionQuery, conds: &[Condition]) -> QueryRequest {
    request(q, ViewKind::TimeSeries, &["vesc1_current.data"], conds)
}

fn keep(results: &[ConditionResult]) -> &ConditionResult {
    results.iter().find(|r| r.id == KEEP_ID).unwrap()
}

#[test]
fn conditions_report_a_broken_condition_and_keep_the_others() {
    let q = session();
    let window = win(&q, 0.0, 180.0);
    let alone = q.conditions(&[good()], window).unwrap();
    let both = q
        .conditions(&[bad(CondMode::Only), good()], window)
        .unwrap();
    assert_eq!(both[0].id, "c_bad");
    assert!(both[0].intervals.is_empty());
    let error = both[0].error.as_ref().unwrap();
    assert_eq!(error.code, "unknown_field");
    assert!(
        error.message.contains("robot_pose.nope"),
        "{}",
        error.message
    );
    assert_eq!(both[1], alone[0]);
    assert!(!alone[0].intervals.is_empty() && alone[0].error.is_none());
    assert_eq!(keep(&both), keep(&alone));
}

#[test]
fn a_broken_condition_alone_gives_no_keep_set() {
    let q = session();
    let window = win(&q, 0.0, 180.0);
    for mode in [CondMode::Only, CondMode::Exclude, CondMode::Highlight] {
        let r = q.conditions(&[bad(mode)], window).unwrap();
        assert_eq!(r.len(), 1, "{mode:?}");
        assert_eq!(r[0].error.as_ref().unwrap().code, "unknown_field");
    }
}

#[test]
fn query_with_a_broken_only_condition_keeps_the_good_ones() {
    let q = session();
    let after = |b| meta(b, "rde.rows_after_conditions");
    let alone = q.run(&current(&q, &[good()])).unwrap();
    let both = q.run(&current(&q, &[good(), bad(CondMode::Only)])).unwrap();
    assert_eq!(meta(&both, FAILED), r#"["c_bad"]"#);
    assert_eq!(after(&both), after(&alone));
    assert_ne!(after(&both), meta(&both, "rde.rows_in_window"));
    let none = q.run(&current(&q, &[bad(CondMode::Only)])).unwrap();
    assert_eq!(after(&none), meta(&none, "rde.rows_in_window"));
}

#[test]
fn query_names_failed_conditions_of_every_mode_in_request_order() {
    let q = session();
    let mut broken_label = cond(
        "label",
        "autonomy_manager_state.state",
        CondOp::Eq,
        json!("NOPE"),
        CondMode::Highlight,
    );
    let mut exclude = bad(CondMode::Exclude);
    exclude.id = "exclude".to_string();
    let mut off = bad(CondMode::Only);
    off.id = "off".to_string();
    off.enabled = false;
    let mut req = current(&q, &[broken_label.clone(), good(), off, exclude]);
    // a filter of the view comes after the workspace conditions
    broken_label.id = "filter".to_string();
    broken_label.mode = CondMode::Only;
    broken_label.min_duration_s = None;
    req.view.filters = vec![broken_label];
    let batch = q.run(&req).unwrap();
    assert_eq!(meta(&batch, FAILED), r#"["label","exclude","filter"]"#);
}

#[test]
fn a_highlight_with_a_bad_duration_or_area_is_named_too() {
    let q = session();
    let mut duration = good();
    duration.mode = CondMode::Highlight;
    duration.min_duration_s = Some(-1.0);
    let area = Condition {
        id: "area".to_string(),
        expr: CondExpr::InArea {
            x: PX.to_string(),
            y: "ping_2_4_ghz.data".to_string(),
            x0: 0.0,
            x1: 1.0,
            y0: 0.0,
            y1: 1.0,
        },
        min_duration_s: None,
        mode: CondMode::Highlight,
        enabled: true,
    };
    let batch = q.run(&current(&q, &[duration, area])).unwrap();
    assert_eq!(meta(&batch, FAILED), r#"["c_good","area"]"#);
}

#[test]
fn query_without_failures_has_an_empty_failed_list() {
    let q = session();
    for (kind, y) in [
        (ViewKind::TimeSeries, "vesc1_current.data"),
        (ViewKind::Table, "vesc1_current.data"),
        (ViewKind::Events, "autonomy_manager_state.state"),
        (ViewKind::Map2d, PY),
        (ViewKind::Summary, "vesc1_current.data"),
    ] {
        for conds in [vec![], vec![good()]] {
            let batch = q.run(&request(&q, kind, &[y], &conds)).unwrap();
            assert_eq!(meta(&batch, FAILED), "[]", "{kind:?}");
        }
    }
}

#[test]
fn export_with_a_broken_condition_fails() {
    let q = session();
    let mut out = Vec::new();
    let mut run = |mode| {
        q.export(
            &current(&q, &[good(), bad(mode)]),
            ExportFormat::Csv,
            &mut out,
        )
    };
    for mode in [CondMode::Only, CondMode::Exclude] {
        assert_eq!(run(mode).unwrap_err().code(), "unknown_field");
    }
    // A highlight does not change the rows of the file.
    run(CondMode::Highlight).unwrap();
}
