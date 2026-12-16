//! Builders of the 2D view requests shared by the tests of the M3 kinds.

#![allow(dead_code)] // each test binary uses a part of the helpers

use rde_model::{
    Align, AlignMethod, CondExpr, CondMode, CondOp, Condition, Encodings, Interval, QueryRequest,
    TimeScope, ViewKind, ViewSpec,
};
use rde_query::test_support::enc;

fn view(kind: ViewKind, encodings: Encodings, align: Option<Align>) -> ViewSpec {
    ViewSpec {
        spec_version: ViewSpec::VERSION,
        id: "test".to_string(),
        kind,
        title: String::new(),
        encodings,
        align,
        filters: Vec::new(),
        ignore_workspace_conditions: false,
        time: TimeScope::Global,
        style: serde_json::json!({}),
    }
}

/// A Map2d of `x` and `y`, colored by `color`.
pub fn map2d(x: &str, y: &str, color: Option<&str>, align: Option<Align>) -> ViewSpec {
    let encodings = Encodings {
        x: Some(enc(x)),
        y: vec![enc(y)],
        color: color.map(enc),
        ..Encodings::default()
    };
    view(ViewKind::Map2d, encodings, align)
}

/// A Scatter of `x` and `y` without align.
pub fn scatter(x: &str, y: &str) -> ViewSpec {
    ViewSpec {
        kind: ViewKind::Scatter,
        ..map2d(x, y, None, None)
    }
}

/// Align on `base`, previous sample, default tolerance.
pub fn align(base: &str) -> Option<Align> {
    Some(Align {
        base: base.to_string(),
        method: AlignMethod::Previous,
        tolerance_s: None,
    })
}

/// Align on `base`, nearest sample, default tolerance.
pub fn align_nearest(base: &str) -> Option<Align> {
    align(base).map(|a| Align {
        method: AlignMethod::Nearest,
        ..a
    })
}

pub fn req(view: ViewSpec, window: Interval) -> QueryRequest {
    req_with(view, window, Vec::new())
}

pub fn req_with(view: ViewSpec, window: Interval, conditions: Vec<Condition>) -> QueryRequest {
    QueryRequest {
        view,
        window,
        pixel_width: 800,
        conditions,
    }
}

/// Drops the time in which `field` equals `value`.
pub fn cond_exclude_eq(field: &str, value: serde_json::Value) -> Condition {
    Condition {
        id: "c1".to_string(),
        expr: CondExpr::Compare {
            field: field.to_string(),
            op: CondOp::Eq,
            value,
        },
        min_duration_s: None,
        mode: CondMode::Exclude,
        enabled: true,
    }
}
