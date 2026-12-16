//! Point results of Map2d and Scatter (M3.3): segments, conditions, the point limit, metadata.

mod common;

use common::{align, align_nearest, cond_exclude_eq, map2d, req, req_with, scatter};
use rde_model::{Bin, ExportFormat, FieldRef, Interval};
use rde_query::test_support::{
    Col, TestCache, at, build_session, col_f64, col_i64, col_str, col_u32, enc, meta, null_stamps,
    on_change, open_fixture, open_fixture_with, periodic, start_ns, win,
};
use rde_query::{QueryError, QueryOptions, SessionQuery};
use serde_json::json;

const PX: &str = "robot_pose.pose.position.x";
const PY: &str = "robot_pose.pose.position.y";
const SIGNAL: &str = "routerboard_base_link_2_4ghz.signal_dbm";

fn gap_session() -> (SessionQuery, Interval, i64) {
    let q = open_fixture("m3_pose_gap");
    let w = win(&q, 0.0, 180.0);
    let start = start_ns(&q);
    (q, w, start)
}

/// How many rows each segment has, by segment number.
fn segment_sizes(segments: &[Option<u32>]) -> Vec<usize> {
    let last = segments.iter().flatten().max().map_or(0, |m| m + 1);
    (0..last)
        .map(|s| segments.iter().filter(|x| **x == Some(s)).count())
        .collect()
}

fn limited(max_points_2d: u32) -> SessionQuery {
    open_fixture_with(
        "m3_pose_gap",
        QueryOptions {
            max_points_2d,
            ..QueryOptions::default()
        },
    )
}

/// Hand made window in seconds.
fn sec(t0: f64, t1: f64) -> Interval {
    Interval {
        t0_ns: at(t0),
        t1_ns: at(t1),
    }
}

#[test]
fn map2d_points_break_at_pose_gap() {
    let (q, w, start) = gap_session();
    let b = q
        .run(&req(map2d(PX, PY, None, align("robot_pose")), w))
        .unwrap();
    assert_eq!(b.num_rows(), 120);
    let seg = col_u32(&b, "segment");
    let t = col_i64(&b, "t_ns");
    assert!(seg[..60].iter().all(|s| *s == Some(0)) && seg[60..].iter().all(|s| *s == Some(1)));
    assert_eq!(t[60], Some(start + 120_000_000_000));
    assert_eq!(meta(&b, "rde.kind"), "map2d");
    assert_eq!(meta(&b, "rde.downsampled"), "false");
    assert_eq!(meta(&b, "rde.base_entry"), "robot_pose");
    assert_eq!(meta(&b, "rde.total_rows"), "120");
    assert_eq!(meta(&b, "rde.bucket_ns"), "0");
    let names: Vec<String> = b
        .schema()
        .fields()
        .iter()
        .map(|f| f.name().clone())
        .collect();
    assert_eq!(
        names,
        ["x", "y", "color", "size", "split", "t_ns", "segment"]
    );
    assert!(col_f64(&b, "color").iter().all(Option::is_none));
    assert!(col_str(&b, "split").iter().all(Option::is_none));
}

#[test]
fn map2d_color_base_drops_samples_outside_pose_tolerance() {
    let (q, w, _) = gap_session();
    // base = radio (every 3 s), pose matched nearest with its hold 2.5 s
    let spec = map2d(
        PX,
        PY,
        Some(SIGNAL),
        align_nearest("routerboard_base_link_2_4ghz"),
    );
    let b = q.run(&req(spec, w)).unwrap();
    assert_eq!(b.num_rows(), 41); // 21 up to t = 60, 20 from t = 120
    assert_eq!(segment_sizes(&col_u32(&b, "segment")), [21, 20]);
    assert_eq!(col_f64(&b, "color")[20], Some(-75.0)); // t = 60 matched pose t = 59
    assert_eq!(meta(&b, "rde.rows_in_window"), "60"); // every radio row, matched or not
    assert_eq!(meta(&b, "rde.rows_after_conditions"), "60");
    assert_eq!(meta(&b, "rde.unmatched_series"), "[]"); // pose matched on some rows
    assert_eq!(meta(&b, "rde.null_stamp_rows"), "{}");
}

#[test]
fn a_base_of_another_topic_still_breaks_at_the_pose_gap() {
    let (q, w, _) = gap_session();
    // Base = the on change state topic (0, 10, 50, 130, 170 s), which has no hold of its own:
    // the pose is silent from 59 to 120 s.
    let spec = map2d(PX, PY, Some("autonomy_manager_state.state"), None);
    let b = q.run(&req(spec, w)).unwrap();
    assert_eq!(meta(&b, "rde.base_entry"), "autonomy_manager_state");
    assert_eq!(segment_sizes(&col_u32(&b, "segment")), [3, 2]);
}

/// A pose at 1 Hz that is silent from 10 to 14 s, and `radio` every 3 s from 0 to 24 s.
fn short_silence() -> TestCache {
    let mut pose = periodic("pose", 1.0);
    let seconds: Vec<f64> = (0..=10).chain(14..=24).map(f64::from).collect();
    pose.t_ns = seconds.iter().map(|s| at(*s)).collect();
    pose.cols = vec![
        ("x", Col::F64(seconds.iter().map(|s| Some(*s)).collect())),
        ("y", Col::F64(vec![Some(0.0); seconds.len()])),
    ];
    let mut radio = periodic("radio", 3.0);
    radio.t_ns = (0..9).map(|i| at(f64::from(i) * 3.0)).collect();
    radio.cols = vec![("v", Col::F64(vec![Some(1.0); 9]))];
    let mut flag = on_change("flag");
    flag.t_ns = vec![at(0.0), at(4.0), at(5.0)];
    flag.cols = vec![(
        "data",
        Col::Bool(vec![Some(false), Some(true), Some(false)]),
    )];
    build_session(25.0, vec![pose, radio, flag], vec![])
}

#[test]
fn a_silence_of_the_pose_breaks_the_path_though_every_base_row_matches() {
    let tc = short_silence();
    let q = SessionQuery::open(&tc.cache).unwrap();
    // The radio row at 12 s takes the pose of 10 s, the one at 15 s a pose after the silence.
    for align in [align_nearest("radio"), align("radio")] {
        let spec = map2d("pose.x", "pose.y", Some("radio.v"), align);
        let b = q.run(&req(spec, sec(0.0, 25.0))).unwrap();
        assert_eq!(col_f64(&b, "x")[4], Some(10.0));
        assert_eq!(segment_sizes(&col_u32(&b, "segment")), [5, 4]);
    }
}

#[test]
fn excluded_time_without_a_base_row_breaks_the_path() {
    let tc = short_silence();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let spec = map2d("pose.x", "pose.y", Some("radio.v"), align_nearest("radio"));
    // Excludes [4, 5) s, between the radio rows at 3 and 6 s.
    let c = cond_exclude_eq("flag.data", json!(true));
    let b = q.run(&req_with(spec, sec(0.0, 25.0), vec![c])).unwrap();
    assert_eq!(meta(&b, "rde.rows_after_conditions"), "9");
    assert_eq!(segment_sizes(&col_u32(&b, "segment")), [2, 3, 4]);
}

#[test]
fn matched_fields_without_any_value_are_named() {
    let (q, _, _) = gap_session();
    // Inside the pose gap no radio row finds a pose within 2.5 s.
    let spec = map2d(
        PX,
        PY,
        Some(SIGNAL),
        align_nearest("routerboard_base_link_2_4ghz"),
    );
    let b = q.run(&req(spec, win(&q, 63.0, 117.0))).unwrap();
    assert_eq!(b.num_rows(), 0);
    assert_eq!(meta(&b, "rde.rows_in_window"), "18");
    assert_eq!(
        meta(&b, "rde.unmatched_series"),
        serde_json::to_string(&[PX, PY]).unwrap()
    );
}

#[test]
fn map2d_exclude_condition_splits_segment() {
    let (q, w, _) = gap_session();
    let c = cond_exclude_eq("is_path_follower_enabled.data", json!(false)); // excludes [20 s, 30 s)
    let b = q
        .run(&req_with(
            map2d(PX, PY, None, align("robot_pose")),
            w,
            vec![c],
        ))
        .unwrap();
    assert_eq!(b.num_rows(), 110);
    assert_eq!(segment_sizes(&col_u32(&b, "segment")), [20, 30, 60]);
    assert_eq!(meta(&b, "rde.rows_in_window"), "120");
    assert_eq!(meta(&b, "rde.rows_after_conditions"), "110");
}

#[test]
fn child_table_points_segment_per_message() {
    let (q, _, _) = gap_session();
    let spec = map2d(
        "path_planner_path.poses[].pose.position.x",
        "path_planner_path.poses[].pose.position.y",
        None,
        None,
    );
    // Up to 175 s: the planner repeats the second path there.
    let b = q.run(&req(spec.clone(), win(&q, 0.0, 175.0))).unwrap();
    assert_eq!(
        col_f64(&b, "x"),
        [0.0, 15.0, 30.0, 1005.0, 1030.0].map(Some)
    );
    assert_eq!(col_u32(&b, "segment"), [0, 0, 0, 1, 1].map(Some));
    let all = q.run(&req(spec, win(&q, 0.0, 180.0))).unwrap();
    assert_eq!(segment_sizes(&col_u32(&all, "segment")), [3, 2, 2]);
}

#[test]
fn points_limit_downsamples_within_segments() {
    let q = limited(50);
    let (w, start) = (win(&q, 0.0, 180.0), start_ns(&q));
    let b = q
        .run(&req(map2d(PX, PY, None, align("robot_pose")), w))
        .unwrap();
    assert_eq!(b.num_rows(), 42); // k = 3: 20 + last per segment
    assert_eq!(meta(&b, "rde.downsampled"), "true");
    assert_eq!(meta(&b, "rde.total_rows"), "120");
    let t = col_i64(&b, "t_ns");
    assert!(
        t.contains(&Some(start + 59_000_000_000)) && t.contains(&Some(start + 179_000_000_000))
    );
    // The first row of each segment stays too.
    assert!(t.contains(&Some(start)) && t.contains(&Some(start + 120_000_000_000)));
}

#[test]
fn scatter_time_on_x() {
    let (q, w, start) = gap_session();
    let b = q
        .run(&req(scatter("@time", "vesc1_current.data"), w))
        .unwrap();
    assert_eq!(b.num_rows(), 360);
    assert_eq!(col_f64(&b, "x")[0], Some(start as f64));
    assert_eq!(meta(&b, "rde.kind"), "scatter");
}

#[test]
fn scatter_split_gives_labels() {
    let labels = vec![(0, "STOPPED"), (1, "RUNNING")];
    let mut t = on_change("state");
    t.t_ns = vec![at(0.0), at(1.0), at(500.0)];
    t.cols = vec![
        ("v", Col::F64(vec![Some(1.0), Some(f64::NAN), Some(3.0)])),
        ("w", Col::I64(vec![Some(4), Some(5), Some(6)])),
        ("mode", Col::Enum(vec![Some(0), Some(1), Some(7)], labels)),
        ("ok", Col::Bool(vec![Some(true), Some(true), Some(false)])),
    ];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut spec = scatter("state.v", "state.w");
    spec.encodings.split = Some(enc("state.mode"));
    spec.encodings.color = Some(enc("state.ok"));
    let b = q.run(&req(spec.clone(), sec(0.0, 600.0))).unwrap();
    // The nan row is dropped (and breaks the segment); a value without a label is its number.
    assert_eq!(col_f64(&b, "x"), [1.0, 3.0].map(Some));
    assert_eq!(
        col_str(&b, "split"),
        [Some("STOPPED".to_string()), Some("7".to_string())]
    );
    assert_eq!(col_f64(&b, "color"), [1.0, 0.0].map(Some));
    assert_eq!(col_u32(&b, "segment"), [0, 1].map(Some));
    spec.encodings.split = Some(enc("state.ok"));
    // Without the nan row in the way: an on change base has no time break.
    spec.encodings.x = Some(enc("state.w"));
    let b = q.run(&req(spec, sec(0.0, 600.0))).unwrap();
    assert_eq!(col_u32(&b, "segment"), [0, 0, 0].map(Some));
    assert_eq!(
        col_str(&b, "split"),
        ["true", "true", "false"].map(|s| Some(s.to_string()))
    );
}

#[test]
fn points_on_stamps_use_receive_time_for_conditions_and_count_null_stamps() {
    // Received every second from 0 to 19 s, stamped 5 s earlier; `flag` is true from 10 s on.
    let mut pose = periodic("pose", 1.0);
    pose.t_ns = (0..20).map(|s| at(f64::from(s))).collect();
    pose.stamp_ns = Some((0..20).map(|s| at(f64::from(s) - 5.0)).collect());
    pose.cols = vec![
        ("x", Col::F64((0..20).map(|s| Some(f64::from(s))).collect())),
        ("y", Col::F64(vec![Some(0.0); 20])),
    ];
    let mut flag = on_change("flag");
    flag.t_ns = vec![at(0.0), at(10.0)];
    flag.cols = vec![("data", Col::Bool(vec![Some(false), Some(true)]))];
    let tc = build_session(20.0, vec![pose, flag], vec![]);
    null_stamps(&tc.cache, "pose", &[3]);
    let q = SessionQuery::open(&tc.cache).unwrap();

    let mut spec = map2d("pose.x", "pose.y", None, None);
    for e in spec.encodings.x.iter_mut().chain(&mut spec.encodings.y) {
        e.use_stamp = true;
    }
    // Stamps in [2, 8) s: the rows received at 7..12 s, of which the condition leaves 10, 11 and
    // 12 s. Their receive times lie after the end of the window.
    let drop_before = cond_exclude_eq("flag.data", json!(false));
    let b = q
        .run(&req_with(spec, sec(2.0, 8.0), vec![drop_before]))
        .unwrap();
    assert_eq!(col_f64(&b, "x"), [10.0, 11.0, 12.0].map(Some));
    assert_eq!(col_i64(&b, "t_ns"), [5.0, 6.0, 7.0].map(|s| Some(at(s))));
    assert_eq!(meta(&b, "rde.rows_in_window"), "6");
    assert_eq!(meta(&b, "rde.rows_after_conditions"), "3");
    // Row 3 was received in the window and has no stamp.
    assert_eq!(
        meta(&b, "rde.null_stamp_rows"),
        json!({ "pose.x": 1, "pose.y": 1 }).to_string()
    );
}

#[test]
fn null_stamps_of_a_base_without_fields_are_counted_as_time() {
    let mut pose = periodic("pose", 1.0);
    pose.t_ns = (0..5).map(|s| at(f64::from(s))).collect();
    pose.stamp_ns = Some(pose.t_ns.clone());
    pose.cols = vec![("x", Col::F64(vec![Some(0.0); 5]))];
    let mut flag = on_change("flag");
    flag.t_ns = vec![at(0.0)];
    flag.cols = vec![("data", Col::Bool(vec![Some(true)]))];
    let tc = build_session(20.0, vec![pose, flag], vec![]);
    null_stamps(&tc.cache, "pose", &[2, 3]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut spec = scatter(FieldRef::TIME, "flag.data");
    spec.align = align("pose");
    spec.encodings.x.as_mut().unwrap().use_stamp = true;
    let b = q.run(&req(spec, sec(0.0, 20.0))).unwrap();
    assert_eq!(b.num_rows(), 3);
    assert_eq!(
        meta(&b, "rde.null_stamp_rows"),
        json!({ "@time": 2 }).to_string()
    );
}

#[test]
fn child_table_points_colored_by_another_topic_segment_per_message() {
    let (q, w, _) = gap_session();
    let spec = map2d(
        "path_planner_path.poses[].pose.position.x",
        "path_planner_path.poses[].pose.position.y",
        Some(SIGNAL),
        align("path_planner_path"),
    );
    let b = q.run(&req(spec, w)).unwrap();
    assert_eq!(segment_sizes(&col_u32(&b, "segment")), [3, 2, 2]);
    // The radio sample before 10 s, 130 s and 175 s.
    let want = [-60.0, -60.0, -60.0, -90.0, -90.0, -90.0, -90.0];
    assert_eq!(col_f64(&b, "color"), want.map(Some));
}

#[test]
fn map2d_export_csv_full_resolution() {
    let q = limited(50);
    let w = win(&q, 0.0, 180.0);
    let mut out = Vec::new();
    q.export(
        &req(map2d(PX, PY, None, align("robot_pose")), w),
        ExportFormat::Csv,
        &mut out,
    )
    .unwrap();
    let s = String::from_utf8(out).unwrap();
    assert_eq!(s.lines().next(), Some("x,y,color,size,split,t_ns,segment"));
    assert_eq!(s.lines().count(), 121);
}

#[test]
fn points_missing_entry_is_unknown_entry_error() {
    let q = open_fixture("m3_v1_no_pose");
    let e = q
        .run(&req(map2d(PX, PY, None, None), win(&q, 0.0, 20.0)))
        .unwrap_err();
    assert!(matches!(e, QueryError::UnknownEntry(n) if n == "robot_pose")); // M2.2 resolve
}

#[test]
fn points_need_x_and_y_that_are_numbers() {
    let (q, w, _) = gap_session();
    let mut no_x = map2d(PX, PY, None, None);
    no_x.encodings.x = None;
    let mut no_y = map2d(PX, PY, None, None);
    no_y.encodings.y.clear();
    for spec in [no_x, no_y] {
        let e = q.run(&req(spec, w)).unwrap_err();
        assert!(matches!(&e, QueryError::InvalidRequest(t) if t == "x_and_y_required"));
    }
    let e = q
        .run(&req(map2d("robot_pose.header.frame_id", PY, None, None), w))
        .unwrap_err();
    assert_eq!(e.code(), "invalid_request");
    let e = q
        .run(&req(scatter("@time", FieldRef::TIME), w))
        .unwrap_err();
    assert_eq!(e.code(), "invalid_request");
}

#[test]
fn binned_maps_and_3d_scenes_are_unsupported_for_now() {
    let (q, w, _) = gap_session();
    let mut binned = map2d(PX, PY, None, None);
    binned.encodings.y[0].bin = Some(Bin::Width(1.0));
    let e = q.run(&req(binned, w)).unwrap_err();
    assert!(matches!(&e, QueryError::Unsupported(t) if t == "map2d arrives in M3.4"));
    let mut scene = map2d(PX, PY, None, None);
    scene.kind = rde_model::ViewKind::Scene3d;
    let e = q.run(&req(scene.clone(), w)).unwrap_err();
    assert!(matches!(&e, QueryError::Unsupported(t) if t == "scene3d arrives in M6"));
    let e = q
        .export(&req(scene, w), ExportFormat::Csv, &mut Vec::new())
        .unwrap_err();
    assert_eq!(e.code(), "unsupported");
}
