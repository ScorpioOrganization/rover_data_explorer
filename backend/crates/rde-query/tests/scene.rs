//! Scene data of the 3D view (M6.7): the pose track, joints, paths and overlays.

use rde_model::{FieldRef, Interval, SessionSchema};
use rde_query::test_support::{
    Col, TestCache, at, build_session, col_f64, col_i64, col_u32, open_fixture, periodic, start_ns,
    win,
};
use rde_query::{QueryOptions, SessionQuery};
use rde_schema::Role;

/// A pose topic whose columns are named like no real message, at `times_s` seconds.
fn odd_pose(times_s: &[f64]) -> rde_query::test_support::TopicSpec {
    let n = times_s.len();
    let column = |value: f64| Col::F64(vec![Some(value); n]);
    let mut pose = periodic("robot_pose", 1.0);
    pose.t_ns = times_s.iter().map(|&s| at(s)).collect();
    pose.cols = vec![
        (
            "where.east",
            Col::F64(times_s.iter().map(|&s| Some(s)).collect()),
        ),
        ("where.north", column(2.0)),
        ("where.up", column(0.5)),
        ("facing.x", column(0.0)),
        ("facing.y", column(0.0)),
        ("facing.z", column(0.6)),
        ("facing.w", column(0.8)),
    ];
    pose
}

/// Gives the columns their roles in schema.json, as the semantics of a type would.
fn set_roles(cache: &TestCache, roles: &[(&str, Role)]) {
    let path = cache.cache.schema_path();
    let mut schema: SessionSchema = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    for (column, role) in roles {
        let field = schema
            .topics
            .iter_mut()
            .flat_map(|t| t.fields.iter_mut())
            .find(|f| f.column == *column)
            .unwrap_or_else(|| panic!("no column {column}"));
        field.role = Some(*role);
    }
    std::fs::write(&path, serde_json::to_vec(&schema).unwrap()).unwrap();
}

const ODD_ROLES: [(&str, Role); 4] = [
    ("where.east", Role::PositionX),
    ("where.north", Role::PositionY),
    ("where.up", Role::PositionZ),
    ("facing.x", Role::Orientation),
];

fn all() -> Interval {
    Interval {
        t0_ns: at(0.0),
        t1_ns: at(1000.0),
    }
}

// 0.707107 is the printed text of the fixture's 90 degree yaw, not FRAC_1_SQRT_2.
#[allow(clippy::approx_constant)]
#[test]
fn pose_track_columns_come_from_roles() {
    let cache = build_session(10.0, vec![odd_pose(&[1.0, 2.0])], Vec::new());
    set_roles(&cache, &ODD_ROLES);
    let q = SessionQuery::open(&cache.cache).unwrap();

    let b = q.pose_track("robot_pose", all(), 100, None).unwrap();
    let names: Vec<_> = b
        .schema()
        .fields()
        .iter()
        .map(|f| f.name().clone())
        .collect();
    assert_eq!(
        names,
        [
            "t_ns", "x", "y", "z", "qx", "qy", "qz", "qw", "c", "segment"
        ]
    );
    assert_eq!(col_i64(&b, "t_ns"), [Some(at(1.0)), Some(at(2.0))]);
    assert_eq!(col_f64(&b, "x"), [Some(1.0), Some(2.0)]);
    assert_eq!(col_f64(&b, "y"), [Some(2.0); 2]);
    assert_eq!(col_f64(&b, "z"), [Some(0.5); 2]);
    assert_eq!(col_f64(&b, "qz"), [Some(0.6); 2]);
    assert_eq!(col_f64(&b, "qw"), [Some(0.8); 2]);
    assert_eq!(col_f64(&b, "c"), [None, None]);

    // A real PoseStamped: the orientation is the one the yaw is derived from.
    let q = open_fixture("m3_pose_gap");
    let b = q
        .pose_track("robot_pose", win(&q, 120.0, 122.0), 100, None)
        .unwrap();
    assert_eq!(col_f64(&b, "qz"), [Some(0.707_107); 2]);
    assert_eq!(col_f64(&b, "qw"), [Some(0.707_107); 2]);
}

#[test]
fn pose_track_thinning_keeps_the_ends() {
    let times: Vec<f64> = (0..100).map(f64::from).collect();
    let cache = build_session(100.0, vec![odd_pose(&times)], Vec::new());
    set_roles(&cache, &ODD_ROLES);
    let q = SessionQuery::open(&cache.cache).unwrap();

    let b = q.pose_track("robot_pose", all(), 10, None).unwrap();
    let t = col_i64(&b, "t_ns");
    assert_eq!(t.len(), 10);
    assert_eq!(t[0], Some(at(0.0)));
    assert_eq!(t[1], Some(at(12.0)));
    assert_eq!(t[9], Some(at(99.0)));

    // Nothing is left out when the rows fit, and two points are the ends.
    let b = q.pose_track("robot_pose", all(), 100, None).unwrap();
    assert_eq!(b.num_rows(), 100);
    let b = q.pose_track("robot_pose", all(), 2, None).unwrap();
    assert_eq!(col_i64(&b, "t_ns"), [Some(at(0.0)), Some(at(99.0))]);
    assert_eq!(
        q.pose_track("robot_pose", all(), 1, None)
            .unwrap_err()
            .code(),
        "invalid_request"
    );
}

#[test]
fn pose_at_is_the_latest_sample_not_after_t() {
    let q = open_fixture("rover_scene");
    let start = start_ns(&q);
    let at_s = |s: f64| start + (s * 1e9) as i64;
    let first = q
        .pose_track("robot_pose", win(&q, 0.0, 10.0), 100, None)
        .unwrap();
    let times: Vec<i64> = col_i64(&first, "t_ns").into_iter().flatten().collect();
    assert_eq!(times, [at_s(1.0), at_s(2.0), at_s(3.0)]);

    let p = q.pose_at("robot_pose", at_s(2.5)).unwrap().unwrap();
    assert_eq!((p.t_ns, p.x, p.y, p.z), (at_s(2.0), 2.0, 2.0, 0.5));
    assert_eq!((p.qx, p.qy, p.qz, p.qw), (0.0, 0.0, 0.0, 1.0));
    let p = q.pose_at("robot_pose", at_s(3.0)).unwrap().unwrap();
    assert_eq!(p.x, 3.0);
    assert_eq!(q.pose_at("robot_pose", at_s(0.5)).unwrap(), None);
}

#[test]
fn pose_track_color_field_is_aligned() {
    let mut signal = periodic("signal", 2.0);
    signal.t_ns = vec![at(2.0), at(4.0)];
    signal.cols = vec![("dbm", Col::F64(vec![Some(-60.0), Some(-70.0)]))];
    let cache = build_session(
        10.0,
        vec![odd_pose(&[1.0, 2.0, 3.0, 4.0, 5.0]), signal],
        Vec::new(),
    );
    set_roles(&cache, &ODD_ROLES);
    let q = SessionQuery::open(&cache.cache).unwrap();

    let color = FieldRef::parse("signal.dbm").unwrap();
    let b = q
        .pose_track("robot_pose", all(), 100, Some(&color))
        .unwrap();
    assert_eq!(
        col_f64(&b, "c"),
        [None, Some(-60.0), Some(-60.0), Some(-70.0), Some(-70.0)]
    );
    // A field of the pose topic itself is its own value.
    let color = FieldRef::parse("robot_pose.where.east").unwrap();
    let b = q
        .pose_track("robot_pose", all(), 100, Some(&color))
        .unwrap();
    assert_eq!(col_f64(&b, "c"), col_f64(&b, "x"));
}

#[test]
fn joints_at_returns_names_and_positions() {
    let q = open_fixture("rover_scene");
    let start = start_ns(&q);
    let (t_ns, joints) = q
        .joints_at("joint_states", start + 3_000_000_000)
        .unwrap()
        .unwrap();
    assert_eq!(t_ns, start + 1_000_000_000);
    assert_eq!(
        joints,
        [("shoulder".to_string(), 0.5), ("elbow".to_string(), -0.25)]
    );
    assert_eq!(q.joints_at("joint_states", start).unwrap(), None);
    assert_eq!(
        q.joints_at("robot_pose", start).unwrap_err().code(),
        "invalid_request"
    );
}

#[test]
fn path_at_reads_the_child_table() {
    let q = open_fixture("rover_scene");
    let start = start_ns(&q);
    let (t_ns, points) = q
        .path_at("path_planner_path", start + 3_000_000_000)
        .unwrap()
        .unwrap();
    assert_eq!(t_ns, start + 2_000_000_000);
    assert_eq!(points, [[1.0, 2.0, 0.0], [2.0, 2.5, 0.0], [3.0, 3.0, 0.25]]);
    assert_eq!(
        q.path_at("path_planner_path", start + 1_000_000_000)
            .unwrap(),
        None
    );
}

#[test]
fn overlays_follow_the_rule_of_map2d() {
    let q = open_fixture("rover_scene");
    let start = start_ns(&q);
    let o = q.overlays_at("robot_pose", start + 3_000_000_000).unwrap();
    assert_eq!(o.goals.len(), 1);
    let goal = &o.goals[0];
    assert_eq!(goal.entry, "path_planner_set_goal");
    assert_eq!(goal.t_ns, start + 2_000_000_000);
    assert_eq!((goal.x, goal.y, goal.z), (4.0, 2.0, 0.5));
    assert!((goal.yaw - std::f64::consts::FRAC_PI_2).abs() < 1e-5);
    assert_eq!(o.paths.len(), 1);
    assert_eq!(o.paths[0].entry, "path_planner_path");
    assert_eq!(o.paths[0].t_ns, start + 2_000_000_000);
    assert_eq!(o.paths[0].points.len(), 3);
    // Entries without a message yet are left out.
    let o = q.overlays_at("robot_pose", start).unwrap();
    assert!(o.goals.is_empty() && o.paths.is_empty());

    let q = open_fixture("m3_v1_no_pose");
    let o = q
        .overlays_at("robot_pose", start_ns(&q) + 5_000_000_000)
        .unwrap();
    assert!(o.goals.is_empty() && o.paths.is_empty());
}

#[test]
fn pose_track_max_points_has_a_ceiling() {
    let times: Vec<f64> = (0..100).map(f64::from).collect();
    let cache = build_session(100.0, vec![odd_pose(&times)], Vec::new());
    set_roles(&cache, &ODD_ROLES);
    let opts = QueryOptions {
        max_points_2d: 10,
        ..QueryOptions::default()
    };
    let q = SessionQuery::open_with(&cache.cache, opts).unwrap();

    let b = q.pose_track("robot_pose", all(), u32::MAX, None).unwrap();
    assert_eq!(b.num_rows(), 10);
    let b = q.pose_track("robot_pose", all(), 5, None).unwrap();
    assert_eq!(b.num_rows(), 5);
}

#[test]
fn pose_track_segments_break_at_silences_and_survive_thinning() {
    // The hold of the topic is 2.5 s: silent from 4 s to 10 s. The pose at 13 s has no x.
    let times = [1.0, 2.0, 3.0, 4.0, 10.0, 11.0, 12.0, 13.0, 14.0, 15.0];
    let mut pose = odd_pose(&times);
    pose.cols[0].1 = Col::F64(times.iter().map(|&s| (s != 13.0).then_some(s)).collect());
    let cache = build_session(20.0, vec![pose], Vec::new());
    set_roles(&cache, &ODD_ROLES);
    let q = SessionQuery::open(&cache.cache).unwrap();
    let track = |max_points| {
        let b = q.pose_track("robot_pose", all(), max_points, None).unwrap();
        let t: Vec<i64> = col_i64(&b, "t_ns").into_iter().flatten().collect();
        let segment: Vec<u32> = col_u32(&b, "segment").into_iter().flatten().collect();
        (t, segment)
    };

    let (t, segment) = track(100);
    assert_eq!(t.len(), 9);
    assert_eq!(segment, [0, 0, 0, 0, 1, 1, 1, 2, 2]);
    // Every segment keeps its first and last pose, also over max_points.
    let (t, segment) = track(2);
    assert_eq!(t, [1.0, 4.0, 10.0, 12.0, 14.0, 15.0].map(at));
    assert_eq!(segment, [0, 0, 1, 1, 2, 2]);
}
