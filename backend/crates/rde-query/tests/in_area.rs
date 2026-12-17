//! InArea conditions (M3.6): sample and hold of a position inside a rectangle.

mod common;

use common::{align, map2d, req_with};
use rde_model::{CondExpr, CondMode, Condition, ConditionError, Interval, ViewKind};
use rde_query::SessionQuery;
use rde_query::test_support::{
    ChildSpec, Col, at, build_session, meta, on_change, open_fixture, periodic, start_ns, win,
};

const PX: &str = "robot_pose.pose.position.x";
const PY: &str = "robot_pose.pose.position.y";

fn in_rect(x: &str, y: &str, rect: [f64; 4], min_duration_s: Option<f64>) -> Condition {
    let [x0, x1, y0, y1] = rect;
    Condition {
        id: "a".to_string(),
        expr: CondExpr::InArea {
            x: x.to_string(),
            y: y.to_string(),
            x0,
            x1,
            y0,
            y1,
        },
        min_duration_s,
        mode: CondMode::Highlight,
        enabled: true,
    }
}

fn area(rect: [f64; 4], min_duration_s: Option<f64>) -> Condition {
    in_rect(PX, PY, rect, min_duration_s)
}

/// The intervals of `c` in the first 180 s of `m3_pose_gap`, in seconds since the start.
fn pose_gap(c: Condition) -> Vec<(f64, f64)> {
    let q = open_fixture("m3_pose_gap");
    let r = q.conditions(&[c], win(&q, 0.0, 180.0)).unwrap();
    seconds(&r[0].intervals, start_ns(&q))
}

fn seconds(intervals: &[Interval], start: i64) -> Vec<(f64, f64)> {
    let s = |t: i64| (t - start) as f64 / 1e9;
    intervals.iter().map(|i| (s(i.t0_ns), s(i.t1_ns))).collect()
}

#[test]
fn in_area_first_segment() {
    assert_eq!(pose_gap(area([0.0, 10.0, -1.0, 1.0], None)), [(0.0, 21.0)]);
}

#[test]
fn in_area_interval_ends_at_hold_across_gap() {
    assert_eq!(
        pose_gap(area([25.0, 1002.0, -1.0, 1.0], None)),
        [(50.0, 61.5), (120.0, 125.0)]
    );
}

#[test]
fn in_area_swapped_bounds_are_normalised() {
    assert_eq!(pose_gap(area([10.0, 0.0, 1.0, -1.0], None)), [(0.0, 21.0)]);
}

#[test]
fn in_area_min_duration() {
    assert_eq!(
        pose_gap(area([25.0, 1002.0, -1.0, 1.0], Some(6.0))),
        [(50.0, 61.5)]
    );
}

#[test]
fn in_area_missing_entry_is_unknown_entry() {
    let q = open_fixture("m3_v1_no_pose");
    let c = area([0.0, 1.0, 0.0, 1.0], None);
    let r = q.conditions(&[c], win(&q, 0.0, 20.0)).unwrap();
    let e = r[0].error.as_ref().unwrap();
    assert_eq!(
        (&*e.code, &*e.message),
        ("unknown_entry", "unknown entry robot_pose")
    );
}

#[test]
fn bad_areas_are_refused() {
    let q = open_fixture("m3_pose_gap");
    let error = |x: &str, y: &str, rect: [f64; 4], min: Option<f64>| {
        q.conditions(&[in_rect(x, y, rect, min)], win(&q, 0.0, 180.0))
            .unwrap()
            .remove(0)
            .error
            .unwrap()
    };
    let invalid = |e: &ConditionError, text: &str| {
        assert_eq!(e.code, "invalid_request", "{e:?}");
        assert!(e.message.contains(text), "{e:?}");
    };
    let unit = [0.0, 1.0, 0.0, 1.0];
    let e = error(PX, "path_planner_set_goal.position.y", unit, None);
    invalid(&e, "area_fields_different_topics");
    let e = error(PX, "robot_pose.pose.position.w", unit, None);
    assert_eq!(e.code, "unknown_field", "{e:?}");
    let e = error("robot_pose.header.frame_id", PY, unit, None);
    invalid(&e, "");
    for bad in [f64::NAN, f64::INFINITY] {
        let e = error(PX, PY, [0.0, bad, 0.0, 1.0], None);
        invalid(&e, "area_bounds_not_finite");
    }
    let e = error(PX, PY, unit, Some(-1.0));
    assert_eq!(e.code, "bad_value");
}

#[test]
fn in_area_as_only_condition_filters_map_points() {
    let q = open_fixture("m3_pose_gap");
    let only = Condition {
        mode: CondMode::Only,
        ..area([0.0, 10.0, -1.0, 1.0], None)
    };
    let spec = map2d(PX, PY, None, align("robot_pose"));
    let b = q
        .run(&req_with(spec, win(&q, 0.0, 180.0), vec![only]))
        .unwrap();
    assert_eq!(b.num_rows(), 21);
}

#[test]
fn the_border_is_inside_and_a_missing_coordinate_is_outside() {
    let mut p = periodic("p", 1.0);
    p.t_ns = (0..6).map(|s| at(f64::from(s))).collect();
    p.cols = vec![
        (
            "x",
            Col::F64(vec![
                Some(1.0),
                Some(2.0),
                None,
                Some(f64::NAN),
                Some(2.5),
                Some(1.5),
            ]),
        ),
        ("y", Col::I64([0, 5, 1, 1, 1, 6].map(Some).to_vec())),
    ];
    let tc = build_session(20.0, vec![p], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let c = in_rect("p.x", "p.y", [1.0, 2.5, 0.0, 5.0], None);
    let w = Interval {
        t0_ns: at(0.0),
        t1_ns: at(20.0),
    };
    let r = q.conditions(&[c], w).unwrap();
    assert_eq!(seconds(&r[0].intervals, at(0.0)), [(0.0, 2.0), (4.0, 5.0)]);
}

#[test]
fn a_message_is_inside_when_one_of_its_points_is() {
    let mut path = on_change("path");
    path.t_ns = [0.0, 4.0, 6.0, 8.0].map(at).to_vec();
    path.cols = vec![("seq", Col::I64([1, 2, 3, 4].map(Some).to_vec()))];
    // No single point of message 1 is inside, though its x and its y are; message 2 is empty.
    path.children = vec![ChildSpec {
        field: "poses",
        parent_row: vec![0, 0, 1, 1, 3],
        cols: vec![
            ("x", Col::F64([0.0, 5.0, 0.0, 9.0, 5.0].map(Some).to_vec())),
            ("y", Col::F64([0.0, 5.0, 5.0, 0.0, 5.0].map(Some).to_vec())),
        ],
    }];
    let tc = build_session(10.0, vec![path], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let w = Interval {
        t0_ns: at(0.0),
        t1_ns: at(10.0),
    };
    let c = in_rect(
        "path.poses[].x",
        "path.poses[].y",
        [4.0, 6.0, 4.0, 6.0],
        None,
    );
    let r = q.conditions(&[c], w).unwrap();
    assert_eq!(seconds(&r[0].intervals, at(0.0)), [(0.0, 4.0), (8.0, 10.0)]);
}

#[test]
fn an_area_over_two_lists_is_refused_the_same_way_by_every_mode() {
    let list = |field| ChildSpec {
        field,
        parent_row: vec![0],
        cols: vec![("v", Col::F64(vec![Some(1.0)]))],
    };
    let mut path = on_change("path");
    path.t_ns = vec![at(0.0)];
    path.cols = vec![("seq", Col::I64(vec![Some(1)]))];
    path.children = vec![list("a"), list("b")];
    let tc = build_session(10.0, vec![path], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let window = Interval {
        t0_ns: at(0.0),
        t1_ns: at(10.0),
    };
    for mode in [CondMode::Only, CondMode::Exclude, CondMode::Highlight] {
        let c = Condition {
            mode,
            ..in_rect("path.a[].v", "path.b[].v", [0.0, 1.0, 0.0, 1.0], None)
        };
        let results = q.conditions(std::slice::from_ref(&c), window).unwrap();
        assert!(results[0].error.is_some(), "{mode:?}");
        let mut spec = map2d("path.seq", "path.seq", None, None);
        spec.kind = ViewKind::TimeSeries;
        spec.encodings.x = None;
        let batch = q.run(&req_with(spec, window, vec![c.clone()])).unwrap();
        let failed = format!("[\"{}\"]", c.id);
        assert_eq!(meta(&batch, "rde.failed_conditions"), failed, "{mode:?}");
    }
}
