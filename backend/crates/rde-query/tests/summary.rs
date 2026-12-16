//! Summary: M3.5 replaces this file with the tests of the summary results.

mod common;

use common::{req, scatter};
use rde_model::{ViewKind, ViewSpec};
use rde_query::QueryError;
use rde_query::test_support::{open_fixture, win};

#[test]
fn summary_is_unsupported_until_m3_5() {
    let q = open_fixture("m3_pose_gap");
    let mut spec = ViewSpec {
        kind: ViewKind::Summary,
        ..scatter("@time", "vesc1_current.data")
    };
    spec.encodings.x = None;
    let e = q.run(&req(spec, win(&q, 0.0, 180.0))).unwrap_err();
    assert!(matches!(e, QueryError::Unsupported(_)), "{e:?}");
}
