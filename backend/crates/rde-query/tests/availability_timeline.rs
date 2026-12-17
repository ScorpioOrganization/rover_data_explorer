//! Availability per time bin and the rows of events.parquet for the timeline (M2.5).

use rde_model::Interval;
use rde_query::test_support::*;
use rde_query::{SessionQuery, meta};

fn window(t0_s: f64, t1_s: f64) -> Interval {
    Interval {
        t0_ns: at(t0_s),
        t1_ns: at(t1_s),
    }
}

fn names(b: &arrow::record_batch::RecordBatch) -> Vec<String> {
    b.schema()
        .fields()
        .iter()
        .map(|f| f.name().clone())
        .collect()
}

/// A periodic topic with one sample every `step_s` from `from_s` (inclusive) to `to_s`
/// (exclusive).
fn periodic_topic(entry: &'static str, step_s: f64, from_s: f64, to_s: f64) -> TopicSpec {
    let mut t = periodic(entry, step_s);
    let n = ((to_s - from_s) / step_s).round() as usize;
    t.t_ns = (0..n).map(|i| at(from_s + i as f64 * step_s)).collect();
    t.cols = vec![("data", Col::F64(vec![Some(1.0); n]))];
    t
}

/// (entry, bin, count, covered) rows.
fn rows(b: &arrow::record_batch::RecordBatch) -> Vec<(String, u32, u64, f64)> {
    let entry = col_str(b, "entry");
    let bin = col_u32(b, "bin");
    let count = col_u64(b, "count");
    let covered = col_f64(b, "covered");
    (0..b.num_rows())
        .map(|i| {
            (
                entry[i].clone().unwrap(),
                bin[i].unwrap(),
                count[i].unwrap(),
                covered[i].unwrap(),
            )
        })
        .collect()
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

#[test]
fn availability_counts_per_bin() {
    let tc = build_session(
        100.0,
        vec![periodic_topic("vesc1_current", 1.0, 0.0, 100.0)],
        vec![],
    );
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .availability(&["vesc1_current".to_string()], window(0.0, 100.0), 10)
        .unwrap();
    assert_eq!(names(&b), vec!["entry", "bin", "count", "covered"]);
    assert_eq!(meta(&b, meta::KIND), "availability");
    let r = rows(&b);
    assert_eq!(r.len(), 10);
    for (i, (entry, bin, count, covered)) in r.iter().enumerate() {
        assert_eq!(entry, "vesc1_current");
        assert_eq!(*bin as usize, i);
        assert_eq!(*count, 10);
        assert!(close(*covered, 1.0), "bin {i}: {covered}");
    }
}

#[test]
fn availability_covered_drops_to_zero_in_silence() {
    // Samples 0..=10 s (1 s, hold 2.5 s): covered until 10 + 2.5 = 12.5 s.
    let tc = build_session(
        100.0,
        vec![periodic_topic("vesc1_current", 1.0, 0.0, 11.0)],
        vec![],
    );
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .availability(&["vesc1_current".to_string()], window(0.0, 100.0), 10)
        .unwrap();
    let r = rows(&b);
    let covered: Vec<f64> = r.iter().map(|x| x.3).collect();
    let counts: Vec<u64> = r.iter().map(|x| x.2).collect();
    assert_eq!(counts, vec![10, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert!(close(covered[0], 1.0), "{covered:?}");
    // 10 s to 12.5 s of the bin 10 s to 20 s.
    assert!(close(covered[1], 0.25), "{covered:?}");
    assert!(covered[2..].iter().all(|c| *c == 0.0), "{covered:?}");
}

#[test]
fn on_change_topic_is_covered_until_session_end() {
    let mut t = on_change("autonomy_manager_state");
    t.t_ns = vec![at(10.0)];
    t.cols = vec![("state", Col::I64(vec![Some(1)]))];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .availability(
            &["autonomy_manager_state".to_string()],
            window(0.0, 600.0),
            6,
        )
        .unwrap();
    let covered: Vec<f64> = rows(&b).iter().map(|x| x.3).collect();
    let expected = [0.9, 1.0, 1.0, 1.0, 1.0, 1.0];
    for (c, e) in covered.iter().zip(expected) {
        assert!(close(*c, e), "{covered:?}");
    }
    assert_eq!(covered.len(), 6);
}

#[test]
fn availability_of_several_entries_and_a_sample_before_the_window() {
    // A sample at 5 s holds (2.5 s hold, 10 s interval: 25 s) into the window from 20 s.
    let tc = build_session(
        100.0,
        vec![
            periodic_topic("a", 10.0, 0.0, 10.0),
            periodic_topic("b", 1.0, 20.0, 30.0),
        ],
        vec![],
    );
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q
        .availability(&["b".to_string(), "a".to_string()], window(20.0, 40.0), 2)
        .unwrap();
    let r = rows(&b);
    let entries: Vec<&str> = r.iter().map(|x| x.0.as_str()).collect();
    assert_eq!(entries, vec!["b", "b", "a", "a"]);
    assert_eq!(r[0].2, 10);
    assert!(close(r[0].3, 1.0));
    // b's last sample at 29 s holds 2.5 s: 30 s to 31.5 s of the bin 30 s to 40 s.
    assert!(close(r[1].3, 0.15), "{r:?}");
    // a's sample at 0 s holds to 25 s: 5 s of the bin 20 s to 30 s.
    assert_eq!(r[2].2, 0);
    assert!(close(r[2].3, 0.5), "{r:?}");
}

#[test]
fn availability_checks_its_arguments() {
    let tc = build_session(
        100.0,
        vec![periodic_topic("vesc1_current", 1.0, 0.0, 10.0)],
        vec![],
    );
    let q = SessionQuery::open(&tc.cache).unwrap();
    let entries = ["vesc1_current".to_string()];
    for bins in [0, 4001] {
        let e = q
            .availability(&entries, window(0.0, 100.0), bins)
            .unwrap_err();
        assert_eq!(e.code(), "invalid_request");
    }
    assert!(q.availability(&entries, window(0.0, 100.0), 4000).is_ok());
    let e = q
        .availability(&["nope".to_string()], window(0.0, 100.0), 10)
        .unwrap_err();
    assert_eq!(e.code(), "unknown_entry");
    let e = q
        .availability(&entries, window(10.0, 10.0), 10)
        .unwrap_err();
    assert_eq!(e.code(), "invalid_request");
}

/// Events rows as (lane, t0, t1, label, value).
type EventTuple = (String, i64, i64, String, Option<i64>);

fn events_of(b: &arrow::record_batch::RecordBatch) -> Vec<EventTuple> {
    let lane = col_str(b, "lane");
    let t0 = col_i64(b, "t0_ns");
    let t1 = col_i64(b, "t1_ns");
    let label = col_str(b, "label");
    let value = col_i64(b, "value");
    (0..b.num_rows())
        .map(|i| {
            (
                lane[i].clone().unwrap(),
                t0[i].unwrap(),
                t1[i].unwrap(),
                label[i].clone().unwrap(),
                value[i],
            )
        })
        .collect()
}

fn row(
    entry: &'static str,
    kind: &'static str,
    field: Option<&'static str>,
    t0_s: f64,
    t1_s: f64,
    label: &'static str,
    value: Option<i64>,
) -> EventRow {
    EventRow {
        entry,
        kind,
        field,
        element: None,
        t0: at(t0_s),
        t1: at(t1_s),
        label,
        value,
    }
}

#[test]
fn timeline_events_filters_by_window() {
    let tc = build_session(
        600.0,
        vec![],
        vec![
            row("m", "state", Some("m.state"), 100.0, 200.0, "HALT", Some(2)),
            row("m", "counter", Some("m.n"), 300.0, 300.0, "+1", Some(1)),
        ],
    );
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q.timeline_events(window(150.0, 250.0)).unwrap();
    assert_eq!(names(&b), vec!["lane", "t0_ns", "t1_ns", "label", "value"]);
    assert_eq!(
        events_of(&b),
        vec![(
            "state:m.state".to_string(),
            at(100.0),
            at(200.0),
            "HALT".to_string(),
            Some(2)
        )]
    );
    // A marker inside the window; a band ending at the window start is outside.
    let b = q.timeline_events(window(200.0, 301.0)).unwrap();
    assert_eq!(
        events_of(&b),
        vec![(
            "counter:m.n".to_string(),
            at(300.0),
            at(300.0),
            "+1".to_string(),
            Some(1)
        )]
    );
    // A marker at the window end is outside (half open window).
    assert_eq!(
        q.timeline_events(window(250.0, 300.0)).unwrap().num_rows(),
        0
    );
}

#[test]
fn timeline_events_name_lanes_by_kind_and_field() {
    let tc = build_session(
        600.0,
        vec![],
        vec![
            row(
                "autonomy_manager_state",
                "state",
                Some("autonomy_manager_state.state"),
                10.0,
                180.0,
                "EXECUTE",
                Some(1),
            ),
            row("robot_pose", "gap", None, 20.0, 30.0, "silent", None),
            row(
                "r3v_voxels",
                "voxel_break",
                Some(""),
                40.0,
                40.0,
                "break",
                None,
            ),
        ],
    );
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q.timeline_events(window(0.0, 600.0)).unwrap();
    let lanes: Vec<String> = events_of(&b).into_iter().map(|e| e.0).collect();
    assert_eq!(
        lanes,
        vec![
            "state:autonomy_manager_state.state",
            "gap:robot_pose",
            "voxel_break:r3v_voxels"
        ]
    );
    assert_eq!(col_i64(&b, "value"), vec![Some(1), None, None]);
    assert_eq!(meta(&b, meta::KIND), "events");
}

#[test]
fn element_lanes_carry_the_element() {
    const FIELD: &str = "rover_can_driver_devices_status.data[].restart_counter";
    let restart = |element, t| EventRow {
        element,
        ..row(
            "rover_can_driver_devices_status",
            "counter",
            Some(FIELD),
            t,
            t,
            "+1",
            Some(1),
        )
    };
    let tc = build_session(
        600.0,
        vec![],
        vec![
            restart(Some("right_front"), 10.0),
            restart(Some("3"), 20.0),
            restart(None, 30.0),
        ],
    );
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q.timeline_events(window(0.0, 600.0)).unwrap();
    let lanes: Vec<String> = events_of(&b).into_iter().map(|e| e.0).collect();
    assert_eq!(
        lanes,
        vec![
            format!("counter:{FIELD}@right_front"),
            format!("counter:{FIELD}@3"),
            format!("counter:{FIELD}"),
        ]
    );
}

#[test]
fn timeline_events_without_file_is_empty() {
    let tc = build_session(600.0, vec![], vec![]);
    std::fs::remove_file(tc.cache.events_path()).unwrap();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q.timeline_events(window(0.0, 600.0)).unwrap();
    assert_eq!(b.num_rows(), 0);
    assert_eq!(names(&b), vec!["lane", "t0_ns", "t1_ns", "label", "value"]);
}

#[test]
fn entries_named_like_the_events_view_open() {
    // Entry names are file stems: a stray `@events.yaml` or `rde.yaml` is an entry too.
    let tc = build_session(
        600.0,
        vec![
            periodic_topic("@events", 1.0, 0.0, 10.0),
            periodic_topic("rde", 1.0, 0.0, 5.0),
        ],
        vec![row(
            "m",
            "counter",
            Some("m.n"),
            300.0,
            300.0,
            "+1",
            Some(1),
        )],
    );
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q.records("@events", window(0.0, 600.0), 100, 0).unwrap();
    assert_eq!(b.num_rows(), 10);
    let b = q.records("rde", window(0.0, 600.0), 100, 0).unwrap();
    assert_eq!(b.num_rows(), 5);
    let b = q.timeline_events(window(0.0, 600.0)).unwrap();
    assert_eq!(col_str(&b, "lane"), vec![Some("counter:m.n".to_string())]);
}
