//! Bar and Histogram: M3.4 replaces this file with the tests of the binned results.

mod common;

use common::{req, scatter};
use rde_model::{ViewKind, ViewSpec};
use rde_query::QueryError;
use rde_query::test_support::{open_fixture, win};

fn of_kind(kind: ViewKind, x: &str, y: &str) -> ViewSpec {
    ViewSpec {
        kind,
        ..scatter(x, y)
    }
}

#[test]
fn bar_and_histogram_are_unsupported_until_m3_4() {
    let q = open_fixture("m3_pose_gap");
    let mut hist = of_kind(ViewKind::Histogram, "vesc1_current.data", "@time");
    hist.encodings.y.clear();
    for spec in [of_kind(ViewKind::Bar, "@time", "vesc1_current.data"), hist] {
        let e = q.run(&req(spec, win(&q, 0.0, 180.0))).unwrap_err();
        assert!(matches!(e, QueryError::Unsupported(_)), "{e:?}");
    }
}
