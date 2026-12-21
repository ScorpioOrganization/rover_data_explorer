//! Alignment of fields of several topics onto a base topic's times (M2.3).

use rde_model::{Align, AlignMethod, ColumnType, SessionSchema, ViewSpec};
use rde_query::test_support::*;
use rde_query::{QueryError, SessionQuery, meta};

const CURRENT: &str = "vesc1_current.data";
const TEMP: &str = "vesc1_temperature.data";
const STATE: &str = "autonomy_manager_state.state";

/// Samples every `step_s` from `from_s` (inclusive) to `to_s` (exclusive).
fn times(from_s: f64, to_s: f64, step_s: f64) -> Vec<i64> {
    let n = ((to_s - from_s) / step_s).round() as usize;
    (0..n).map(|i| at(from_s + i as f64 * step_s)).collect()
}

/// vesc1_current: periodic 0.5 s, samples 0..100 s, value 5.0.
fn current() -> TopicSpec {
    let mut t = periodic("vesc1_current", 0.5);
    t.t_ns = times(0.0, 100.0, 0.5);
    t.cols = vec![("data", Col::F64(vec![Some(5.0); t.t_ns.len()]))];
    t
}

/// vesc1_temperature: periodic 10 s (hold 25 s) with the given samples.
fn temperature(samples: &[(f64, f64)]) -> TopicSpec {
    let mut t = periodic("vesc1_temperature", 10.0);
    t.t_ns = samples.iter().map(|s| at(s.0)).collect();
    t.cols = vec![(
        "data",
        Col::F64(samples.iter().map(|s| Some(s.1)).collect()),
    )];
    t
}

/// Temperature at 0.3, 10.3, ..., 50.3 s with values 30..35, then silent.
fn temperature_six() -> TopicSpec {
    let samples: Vec<(f64, f64)> = (0..6)
        .map(|i| (0.3 + 10.0 * f64::from(i), 30.0 + f64::from(i)))
        .collect();
    temperature(&samples)
}

/// autonomy_manager_state.state on change with (time s, value) samples.
fn state(samples: &[(f64, i64)]) -> TopicSpec {
    let mut t = on_change("autonomy_manager_state");
    t.t_ns = samples.iter().map(|s| at(s.0)).collect();
    t.cols = vec![(
        "state",
        Col::Enum(
            samples.iter().map(|s| Some(s.1)).collect(),
            vec![(0, "IDLE"), (1, "EXECUTE"), (2, "HALT")],
        ),
    )];
    t
}

fn session(topics: Vec<TopicSpec>) -> TestCache {
    build_session(600.0, topics, vec![])
}

fn query(tc: &TestCache) -> SessionQuery {
    SessionQuery::open(&tc.cache).unwrap()
}

/// A view of `fields` (as Y) aligned on `base` with `method` and `tolerance_s`.
fn spec(fields: &[&str], align: Option<(&str, AlignMethod, Option<f64>)>) -> ViewSpec {
    let mut view = ts_request(fields, (0.0, 100.0), 1000).view;
    view.align = align.map(|(base, method, tolerance_s)| Align {
        base: base.to_string(),
        method,
        tolerance_s,
    });
    view
}

fn on_current(method: AlignMethod, tolerance_s: Option<f64>) -> ViewSpec {
    spec(
        &[CURRENT, TEMP],
        Some(("vesc1_current", method, tolerance_s)),
    )
}

#[test]
fn previous_within_default_tolerance_matches() {
    let tc = session(vec![current(), temperature_six()]);
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Previous, None),
        (0.0, 100.0),
    );
    // Diff 9.7 s <= hold 25 s.
    assert_eq!(value_at(&b, TEMP, at(60.0)), Some(35.0));
    assert_eq!(value_at(&b, TEMP, at(10.0)), Some(30.0));
    assert_eq!(value_at(&b, TEMP, at(10.5)), Some(31.0));
    // Base fields keep their own values.
    assert_eq!(value_at(&b, CURRENT, at(60.0)), Some(5.0));
    assert_eq!(meta(&b, meta::BASE_ENTRY), "vesc1_current");
    assert_eq!(b.num_rows(), 200);
}

#[test]
fn previous_outside_tolerance_is_null() {
    let tc = session(vec![current(), temperature_six()]);
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Previous, None),
        (0.0, 100.0),
    );
    // Last temperature at 50.3 s: diff 39.7 s > 25 s, so null, not 35.0.
    assert_eq!(value_at(&b, TEMP, at(90.0)), None);
    // Before the first temperature sample nothing precedes.
    assert_eq!(value_at(&b, TEMP, at(0.0)), None);
    assert_eq!(meta(&b, meta::UNMATCHED_SERIES), "[]");
}

#[test]
fn tolerance_boundary_is_inclusive() {
    let tc = session(vec![current(), temperature_six()]);
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Previous, Some(9.7)),
        (0.0, 100.0),
    );
    assert_eq!(value_at(&b, TEMP, at(60.0)), Some(35.0));
    // Diff 10.2 s > 9.7 s.
    assert_eq!(value_at(&b, TEMP, at(60.5)), None);
}

#[test]
fn nearest_prefers_closer_sample_and_earlier_on_tie() {
    let tc = session(vec![current(), temperature(&[(0.0, 30.0), (11.0, 31.0)])]);
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Nearest, Some(10.0)),
        (0.0, 100.0),
    );
    // 5.5 s from both: the earlier sample.
    assert_eq!(value_at(&b, TEMP, at(5.5)), Some(30.0));
    // 6.0 s back, 5.0 s ahead: the later one.
    assert_eq!(value_at(&b, TEMP, at(6.0)), Some(31.0));
    // Exact times match their own sample.
    assert_eq!(value_at(&b, TEMP, at(11.0)), Some(31.0));
    // 21.0 s: 10.0 s back (inclusive), nothing ahead.
    assert_eq!(value_at(&b, TEMP, at(21.0)), Some(31.0));
    assert_eq!(value_at(&b, TEMP, at(21.5)), None);
}

#[test]
fn linear_interpolates_between_neighbours() {
    let tc = session(vec![current(), temperature(&[(0.0, 30.0), (11.0, 31.0)])]);
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Linear, Some(25.0)),
        (0.0, 100.0),
    );
    assert_eq!(value_at(&b, TEMP, at(5.5)), Some(30.5));
    // t_b == t_p gives v_p.
    assert_eq!(value_at(&b, TEMP, at(0.0)), Some(30.0));
    assert_eq!(value_at(&b, TEMP, at(11.0)), Some(31.0));
}

#[test]
fn linear_with_one_side_outside_tolerance_is_null() {
    let tc = session(vec![current(), temperature_six()]);
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Linear, Some(6.0)),
        (0.0, 100.0),
    );
    // Previous at 50.3 s is within 6 s, no next sample: null.
    assert_eq!(value_at(&b, TEMP, at(55.0)), None);
    // 25.0 s: 20.3 (4.7 s back) and 30.3 (5.3 s ahead) are within: 32 + 0.47.
    let v = value_at(&b, TEMP, at(25.0)).unwrap();
    assert!((v - 32.47).abs() < 1e-9, "{v}");
    // 15.0 s: previous 10.3 (4.7 s) within, next 20.3 (5.3 s) within.
    assert!(value_at(&b, TEMP, at(15.0)).is_some());
}

#[test]
fn enum_falls_back_to_previous_under_linear() {
    let tc = session(vec![current(), state(&[(10.0, 1), (20.0, 2)])]);
    let b = frame(
        &query(&tc),
        &spec(
            &[CURRENT, STATE],
            Some(("vesc1_current", AlignMethod::Linear, None)),
        ),
        (0.0, 100.0),
    );
    // Half way between 1 and 2: previous gives 1, never 1.5.
    assert_eq!(value_at(&b, STATE, at(15.0)), Some(1.0));
    assert_eq!(value_at(&b, STATE, at(19.5)), Some(1.0));
    assert_eq!(value_at(&b, STATE, at(20.0)), Some(2.0));
    assert_eq!(value_at(&b, STATE, at(9.5)), None);
}

#[test]
fn on_change_topic_default_tolerance_is_unbounded() {
    let tc = session(vec![current(), state(&[(10.0, 1)])]);
    let b = frame(
        &query(&tc),
        &spec(
            &[CURRENT, STATE],
            Some(("vesc1_current", AlignMethod::Previous, None)),
        ),
        (0.0, 100.0),
    );
    // 89.5 s after the state was set: still EXECUTE.
    assert_eq!(value_at(&b, STATE, at(99.5)), Some(1.0));
}

#[test]
fn all_unmatched_series_reported() {
    let tc = session(vec![current(), temperature_six()]);
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Previous, Some(0.1)),
        (0.0, 100.0),
    );
    // Every base time is >= 0.2 s from a temperature sample.
    assert_eq!(
        meta(&b, meta::UNMATCHED_SERIES),
        r#"["vesc1_temperature.data"]"#
    );
    assert!(col_f64(&b, TEMP).iter().all(|v| v.is_none()));
    assert_eq!(b.num_rows(), 200);
}

#[test]
fn default_base_is_densest_y() {
    let tc = session(vec![current(), temperature_six()]);
    let b = frame(&query(&tc), &spec(&[TEMP, CURRENT], None), (0.0, 100.0));
    assert_eq!(meta(&b, meta::BASE_ENTRY), "vesc1_current");
    assert_eq!(b.num_rows(), 200);
    assert_eq!(value_at(&b, TEMP, at(20.5)), Some(32.0));
}

#[test]
fn explicit_base_is_used() {
    let tc = session(vec![current(), temperature_six()]);
    let b = frame(
        &query(&tc),
        &spec(
            &[TEMP, CURRENT],
            Some(("vesc1_temperature", AlignMethod::Previous, None)),
        ),
        (0.0, 100.0),
    );
    assert_eq!(meta(&b, meta::BASE_ENTRY), "vesc1_temperature");
    let t: Vec<i64> = col_i64(&b, "t_ns").into_iter().flatten().collect();
    assert_eq!(t, [0.3, 10.3, 20.3, 30.3, 40.3, 50.3].map(at).to_vec());
    assert_eq!(value_at(&b, TEMP, at(20.3)), Some(32.0));
    // Current matched onto temperature times (previous sample at 20.0 s).
    assert_eq!(value_at(&b, CURRENT, at(20.3)), Some(5.0));
}

#[test]
fn matched_topic_with_use_stamp_runs_on_its_stamps() {
    // Temperature stamps 2 s before receive: 30 at -1.7 s, 31 at 8.3 s, ...
    let mut temp = temperature_six();
    temp.stamp_ns = Some(temp.t_ns.iter().map(|t| t - 2_000_000_000).collect());
    let tc = session(vec![current(), temp]);
    let mut view = on_current(AlignMethod::Previous, None);
    let b = frame(&query(&tc), &view, (0.0, 100.0));
    assert_eq!(value_at(&b, TEMP, at(9.0)), Some(30.0));
    view.encodings.y[1].use_stamp = true;
    let b = frame(&query(&tc), &view, (0.0, 100.0));
    // Base rows keep their receive times; the temperature is matched by its stamps.
    assert_eq!(b.num_rows(), 200);
    assert_eq!(value_at(&b, TEMP, at(9.0)), Some(31.0));
    assert_eq!(value_at(&b, TEMP, at(8.0)), Some(30.0));
}

#[test]
#[should_panic(expected = "UnknownEntry")]
fn base_outside_the_schema_is_unknown_entry() {
    let tc = session(vec![current(), temperature_six()]);
    frame(
        &query(&tc),
        &spec(
            &[TEMP, CURRENT],
            Some(("nope", AlignMethod::Previous, None)),
        ),
        (0.0, 100.0),
    );
}

fn devices_status() -> TopicSpec {
    let mut t = periodic("rover_can_driver_devices_status", 1.0);
    t.t_ns = vec![at(0.0), at(1.0), at(2.0)];
    t.cols = vec![("count", Col::I64(vec![Some(2), Some(2), Some(1)]))];
    t.children = vec![ChildSpec {
        field: "data",
        parent_row: vec![0, 0, 1, 1, 2],
        cols: vec![(
            "restart_counter",
            Col::I64(vec![Some(7), Some(0), Some(8), Some(1), Some(2)]),
        )],
    }];
    t
}

const RESTARTS: &str = "rover_can_driver_devices_status.data[].restart_counter";

#[test]
fn matched_child_field_of_other_topic_is_rejected() {
    let tc = session(vec![current(), devices_status()]);
    let mut req = ts_request(&[CURRENT], (0.0, 100.0), 1000);
    req.view.encodings.split = Some(enc(RESTARTS));
    let e = query(&tc).run(&req).unwrap_err();
    assert!(
        matches!(&e, QueryError::InvalidRequest(t) if t == "child table fields need their topic as base"),
        "{e:?}"
    );
}

#[test]
fn child_field_of_the_base_topic_is_matched_onto() {
    let tc = session(vec![current(), devices_status()]);
    let b = frame(
        &query(&tc),
        &spec(
            &[RESTARTS, CURRENT],
            Some((
                "rover_can_driver_devices_status",
                AlignMethod::Previous,
                None,
            )),
        ),
        (0.0, 100.0),
    );
    // One row per child element, current matched onto each.
    assert_eq!(b.num_rows(), 5);
    assert_eq!(col_f64(&b, CURRENT), vec![Some(5.0); 5]);
    assert_eq!(
        col_f64(&b, RESTARTS),
        [7.0, 0.0, 8.0, 1.0, 2.0].map(Some).to_vec()
    );
}

/// Series of a time series: (t_ns, v) rows.
fn rows(b: &arrow::record_batch::RecordBatch, name: &str) -> Vec<(i64, Option<f64>)> {
    series(b, name).into_iter().map(|r| (r.0, r.1)).collect()
}

fn series_names(b: &arrow::record_batch::RecordBatch) -> Vec<String> {
    let mut names: Vec<String> = col_str(b, "series").into_iter().flatten().collect();
    names.dedup();
    names
}

#[test]
fn split_from_another_topic_matches_on_each_series_times() {
    let tc = session(vec![
        current(),
        temperature_six(),
        state(&[(10.0, 1), (60.0, 2)]),
    ]);
    let mut req = ts_request(&[CURRENT, TEMP], (0.0, 100.0), 1000);
    // No align: method previous, default tolerance (the state is on change: unbounded).
    req.view.encodings.split = Some(enc(STATE));
    let b = query(&tc).run(&req).unwrap();
    let c1 = rows(&b, "vesc1_current.data|1");
    assert_eq!(c1.len(), 100);
    assert_eq!(c1.first().unwrap().0, at(10.0));
    assert_eq!(c1.last().unwrap().0, at(59.5));
    assert!(c1.iter().all(|r| r.1 == Some(5.0)));
    let c2 = rows(&b, "vesc1_current.data|2");
    assert_eq!(c2.len(), 80);
    assert_eq!(c2.first().unwrap().0, at(60.0));
    assert_eq!(c2.last().unwrap().0, at(99.5));
    // 0.3 s has no state yet: left out.
    assert_eq!(
        rows(&b, "vesc1_temperature.data|1"),
        vec![
            (at(10.3), Some(31.0)),
            (at(20.3), Some(32.0)),
            (at(30.3), Some(33.0)),
            (at(40.3), Some(34.0)),
            (at(50.3), Some(35.0)),
        ]
    );
    assert_eq!(
        series_names(&b),
        [
            "vesc1_current.data|1",
            "vesc1_current.data|2",
            "vesc1_temperature.data|1"
        ]
    );
    assert_eq!(meta(&b, meta::BASE_ENTRY), "");
    assert_eq!(meta(&b, meta::UNMATCHED_SERIES), "[]");
}

#[test]
fn split_series_without_any_match_is_listed() {
    // The state is set only after the window: no row of either Y matches.
    let tc = session(vec![current(), temperature_six(), state(&[(200.0, 1)])]);
    let mut req = ts_request(&[CURRENT, TEMP], (0.0, 100.0), 1000);
    req.view.encodings.split = Some(enc(STATE));
    let b = query(&tc).run(&req).unwrap();
    assert_eq!(b.num_rows(), 0);
    assert_eq!(
        meta(&b, meta::UNMATCHED_SERIES),
        r#"["vesc1_current.data","vesc1_temperature.data"]"#
    );
}

#[test]
fn split_tolerance_applies_to_the_split_topic() {
    // tolerance_s 1.0 with previous: the state (set at 10 s) matches only 10.0 .. 11.0 s.
    let tc = session(vec![current(), state(&[(10.0, 1)])]);
    let mut req = ts_request(&[CURRENT], (0.0, 100.0), 1000);
    req.view.encodings.split = Some(enc(STATE));
    req.view.align = Some(Align {
        base: "vesc1_current".to_string(),
        method: AlignMethod::Previous,
        tolerance_s: Some(1.0),
    });
    let b = query(&tc).run(&req).unwrap();
    let t: Vec<i64> = rows(&b, "vesc1_current.data|1")
        .iter()
        .map(|r| r.0)
        .collect();
    assert_eq!(t, vec![at(10.0), at(10.5), at(11.0)]);
}

/// rover_gear.data: periodic 10 s (hold 25 s), Int values 1 at 10 s and 2 at 20 s.
fn gear() -> TopicSpec {
    let mut t = periodic("rover_gear", 10.0);
    t.t_ns = vec![at(10.0), at(20.0)];
    t.cols = vec![("data", Col::I64(vec![Some(1), Some(2)]))];
    t
}

#[test]
fn split_of_another_topic_is_categorical_under_linear() {
    // R-M2-14: a split field always aligns with previous, whatever the method.
    let tc = session(vec![current(), gear()]);
    let mut req = ts_request(&[CURRENT], (0.0, 100.0), 1000);
    req.view.encodings.split = Some(enc("rover_gear.data"));
    for method in [AlignMethod::Linear, AlignMethod::Nearest] {
        req.view.align = Some(Align {
            base: "vesc1_current".to_string(),
            method,
            tolerance_s: None,
        });
        let b = query(&tc).run(&req).unwrap();
        assert_eq!(
            series_names(&b),
            ["vesc1_current.data|1", "vesc1_current.data|2"],
            "{method:?}"
        );
        // Previous: 1 from 10.0 to 19.5 s, 2 from 20.0 s for the hold (25 s).
        let one: Vec<i64> = rows(&b, "vesc1_current.data|1")
            .iter()
            .map(|r| r.0)
            .collect();
        assert_eq!(one, times(10.0, 20.0, 0.5), "{method:?}");
        let two = rows(&b, "vesc1_current.data|2");
        assert_eq!(two.first().unwrap().0, at(20.0), "{method:?}");
        assert_eq!(two.last().unwrap().0, at(45.0), "{method:?}");
    }
}

#[test]
fn negative_or_nan_tolerance_is_invalid() {
    let tc = session(vec![current(), temperature_six()]);
    for tolerance_s in [-1.0, f64::NAN] {
        let mut req = ts_request(&[CURRENT], (0.0, 100.0), 1000);
        req.view.encodings.split = Some(enc(TEMP));
        req.view.align = Some(Align {
            base: "vesc1_current".to_string(),
            method: AlignMethod::Previous,
            tolerance_s: Some(tolerance_s),
        });
        let e = query(&tc).run(&req).unwrap_err();
        assert!(
            matches!(&e, QueryError::InvalidRequest(t) if t.contains("tolerance_s")),
            "{tolerance_s}: {e:?}"
        );
    }
}

#[test]
fn samples_outside_the_window_within_tolerance_still_match() {
    // Window 20..30 s; temperature only at 19.0 s and 31.0 s, both outside the window.
    let tc = session(vec![
        current(),
        temperature(&[(0.0, 30.0), (19.0, 31.0), (31.0, 32.0), (40.0, 33.0)]),
    ]);
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Nearest, Some(2.0)),
        (20.0, 30.0),
    );
    assert_eq!(b.num_rows(), 20);
    // 1.0 s back to 19.0 s, 1.5 s ahead to 31.0 s.
    assert_eq!(value_at(&b, TEMP, at(20.0)), Some(31.0));
    assert_eq!(value_at(&b, TEMP, at(29.5)), Some(32.0));
    assert_eq!(value_at(&b, TEMP, at(25.0)), None);
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Previous, Some(2.0)),
        (20.0, 30.0),
    );
    assert_eq!(value_at(&b, TEMP, at(21.0)), Some(31.0));
    assert_eq!(value_at(&b, TEMP, at(21.5)), None);
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Linear, Some(12.0)),
        (20.0, 30.0),
    );
    // 19.0 s (31) and 31.0 s (32), both outside the window.
    assert_eq!(value_at(&b, TEMP, at(25.0)), Some(31.5));
}

#[test]
fn duplicate_times_in_a_matched_topic_take_the_later_row() {
    let tc = session(vec![
        current(),
        temperature(&[(10.0, 30.0), (10.0, 31.0), (20.0, 40.0)]),
    ]);
    for method in [
        AlignMethod::Previous,
        AlignMethod::Nearest,
        AlignMethod::Linear,
    ] {
        let b = frame(&query(&tc), &on_current(method, None), (0.0, 100.0));
        assert_eq!(value_at(&b, TEMP, at(10.0)), Some(31.0), "{method:?}");
    }
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Previous, None),
        (0.0, 100.0),
    );
    assert_eq!(value_at(&b, TEMP, at(12.0)), Some(31.0));
    let b = frame(
        &query(&tc),
        &on_current(AlignMethod::Linear, None),
        (0.0, 100.0),
    );
    // Between 31 at 10 s (not 30) and 40 at 20 s.
    assert_eq!(value_at(&b, TEMP, at(15.0)), Some(35.5));
}

/// battery_target.data on change (unbounded default tolerance) with Float values.
fn target(samples: &[(f64, f64)]) -> TopicSpec {
    let mut t = on_change("battery_target");
    t.t_ns = samples.iter().map(|s| at(s.0)).collect();
    t.cols = vec![(
        "data",
        Col::F64(samples.iter().map(|s| Some(s.1)).collect()),
    )];
    t
}

const TARGET: &str = "battery_target.data";

#[test]
fn nearest_and_linear_with_unbounded_tolerance() {
    let tc = session(vec![current(), target(&[(10.0, 1.0), (60.0, 6.0)])]);
    let view = |method| spec(&[CURRENT, TARGET], Some(("vesc1_current", method, None)));
    let b = frame(&query(&tc), &view(AlignMethod::Nearest), (0.0, 100.0));
    // 10 s ahead and 39.5 s back: any distance matches.
    assert_eq!(value_at(&b, TARGET, at(0.0)), Some(1.0));
    assert_eq!(value_at(&b, TARGET, at(34.5)), Some(1.0));
    // Tie at 35 s: the earlier sample.
    assert_eq!(value_at(&b, TARGET, at(35.0)), Some(1.0));
    assert_eq!(value_at(&b, TARGET, at(35.5)), Some(6.0));
    assert_eq!(value_at(&b, TARGET, at(99.5)), Some(6.0));
    let b = frame(&query(&tc), &view(AlignMethod::Linear), (0.0, 100.0));
    // 50 s between the samples, still interpolated; one side missing gives null.
    assert_eq!(value_at(&b, TARGET, at(35.0)), Some(3.5));
    assert_eq!(value_at(&b, TARGET, at(5.0)), None);
    assert_eq!(value_at(&b, TARGET, at(99.5)), None);
}

#[test]
fn a_split_alone_under_linear_reads_no_next_sample() {
    // The split is matched with previous (R-M2-14): the next sample of its topic is never used.
    let tc = session(vec![current(), gear(), temperature_six()]);
    let q = query(&tc);
    let mut view = spec(
        &[CURRENT],
        Some(("vesc1_current", AlignMethod::Linear, None)),
    );
    view.encodings.split = Some(enc("rover_gear.data"));
    let sql = frame_sql(&q, &view, (0.0, 100.0));
    assert!(!sql.contains("AS n0"), "{sql}");
    // A Y of another topic is interpolated: its topic needs the next sample.
    let mut view = spec(
        &[CURRENT, TEMP],
        Some(("vesc1_current", AlignMethod::Linear, None)),
    );
    view.encodings.split = Some(enc("rover_gear.data"));
    let sql = frame_sql(&q, &view, (0.0, 100.0));
    assert!(sql.contains("AS n0"), "{sql}");
    assert!(!sql.contains("AS n1"), "{sql}");
}

/// autonomy_manager_state with a null sample at 60 s: 1 from 10 s, no value from 60 s.
fn state_then_null() -> TopicSpec {
    let mut t = state(&[(10.0, 1), (60.0, 2)]);
    t.cols = vec![(
        "state",
        Col::Enum(vec![Some(1), None], vec![(1, "EXECUTE"), (2, "HALT")]),
    )];
    t
}

#[test]
fn matched_split_null_value_counts_as_matched() {
    let tc = session(vec![current(), state_then_null()]);
    let mut req = ts_request(&[CURRENT], (0.0, 100.0), 1000);
    req.view.encodings.split = Some(enc(STATE));
    let b = query(&tc).run(&req).unwrap();
    // Before 10 s there is no state sample: no match, left out.
    assert_eq!(
        series_names(&b),
        ["vesc1_current.data|1", "vesc1_current.data|__null__"]
    );
    let null = rows(&b, "vesc1_current.data|__null__");
    assert_eq!(null.first().unwrap().0, at(60.0));
    assert_eq!(null.last().unwrap().0, at(99.5));
    // A window with only the null sample before it is matched too.
    req.window.t0_ns = at(70.0);
    let b = query(&tc).run(&req).unwrap();
    assert_eq!(series_names(&b), ["vesc1_current.data|__null__"]);
    assert_eq!(meta(&b, meta::UNMATCHED_SERIES), "[]");
}

#[test]
fn matched_int_under_linear_is_float_column() {
    let tc = session(vec![current(), gear(), state(&[(10.0, 1)])]);
    let q = query(&tc);
    let types = |method| {
        let view = spec(
            &[CURRENT, "rover_gear.data", STATE],
            Some(("vesc1_current", method, None)),
        );
        frame_types(&q, &view, (0.0, 100.0))
    };
    assert_eq!(
        types(AlignMethod::Linear),
        [ColumnType::Float, ColumnType::Float, ColumnType::Enum]
    );
    assert_eq!(
        types(AlignMethod::Previous),
        [ColumnType::Float, ColumnType::Int, ColumnType::Enum]
    );
}

#[test]
fn tolerance_edges_are_inclusive_exactly() {
    // Window 20..30 s, tolerance 2 s: base samples at 20.0 and 29.5 s.
    let at_ns = |samples: [(i64, f64); 2]| {
        let mut t = temperature(&[(0.0, samples[0].1), (0.0, samples[1].1)]);
        t.t_ns = samples.iter().map(|s| s.0).collect();
        session(vec![current(), t])
    };
    let (before, after) = (at(18.0), at(31.5));
    for method in [AlignMethod::Previous, AlignMethod::Nearest] {
        let view = on_current(method, Some(2.0));
        let tc = at_ns([(before, 1.0), (after, 2.0)]);
        let b = frame(&query(&tc), &view, (20.0, 30.0));
        assert_eq!(value_at(&b, TEMP, at(20.0)), Some(1.0), "{method:?}");
        let next = (method == AlignMethod::Nearest).then_some(2.0);
        assert_eq!(value_at(&b, TEMP, at(29.5)), next, "{method:?}");
        // One ns farther matches nothing.
        let tc = at_ns([(before - 1, 1.0), (after + 1, 2.0)]);
        let b = frame(&query(&tc), &view, (20.0, 30.0));
        assert_eq!(value_at(&b, TEMP, at(20.0)), None, "{method:?}");
        assert_eq!(value_at(&b, TEMP, at(29.5)), None, "{method:?}");
    }
}

#[test]
fn same_topic_split_counts_only_the_rows_left_out() {
    // The split value of the same topic comes from the row itself, so its use_stamp leaves
    // no row out; only the Y on stamps does.
    let mut t = current();
    t.stamp_ns = Some(t.t_ns.clone());
    t.cols.push(("mode", Col::I64(vec![Some(1); t.t_ns.len()])));
    let tc = session(vec![t]);
    null_stamps(&tc.cache, "vesc1_current", &[3, 4]);
    let q = query(&tc);
    let run = |y_stamp: bool, split_stamp: bool| {
        let mut req = ts_request(&[CURRENT], (0.0, 100.0), 1000);
        req.view.encodings.y[0].use_stamp = y_stamp;
        let mut split = enc("vesc1_current.mode");
        split.use_stamp = split_stamp;
        req.view.encodings.split = Some(split);
        let b = q.run(&req).unwrap();
        (
            rows(&b, "vesc1_current.data|1")
                .iter()
                .filter(|r| r.1.is_some())
                .count(),
            meta(&b, meta::NULL_STAMP_ROWS),
        )
    };
    assert_eq!(run(false, true), (200, "{}".to_string()));
    assert_eq!(
        run(true, false),
        (198, r#"{"vesc1_current.data":2}"#.to_string())
    );
}

#[test]
fn matched_split_order_is_stable_on_equal_times() {
    // Three samples at every time: downsampled, the first and last of a bucket are the first and
    // last in file order, with a split of another topic as without one.
    let mut t = periodic("vesc1_current", 0.5);
    t.t_ns = times(0.0, 100.0, 0.5)
        .into_iter()
        .flat_map(|t| [t; 3])
        .collect();
    t.cols = vec![(
        "data",
        Col::F64((0..t.t_ns.len()).map(|i| Some(i as f64)).collect()),
    )];
    let tc = session(vec![t, state(&[(0.0, 1)])]);
    let q = query(&tc);
    let mut req = ts_request(&[CURRENT], (0.0, 100.0), 10);
    let plain = rows(&q.run(&req).unwrap(), CURRENT);
    assert!(plain.len() <= 22, "downsampled: {}", plain.len());
    req.view.encodings.split = Some(enc(STATE));
    let split = rows(&q.run(&req).unwrap(), "vesc1_current.data|1");
    assert_eq!(split, plain);
}

/// `robot_pose` every 10 s with the given headings in the column `yaw`, a derived angle unless
/// `recorded`.
fn headings(yaw: &[f64], recorded: bool) -> TestCache {
    let mut t = periodic("robot_pose", 10.0);
    t.t_ns = (0..yaw.len()).map(|i| at(10.0 * i as f64)).collect();
    t.cols = vec![("yaw", Col::F64(yaw.iter().map(|v| Some(*v)).collect()))];
    let tc = session(vec![current(), t]);
    let path = tc.cache.schema_path();
    let mut schema: SessionSchema =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    for topic in schema.topics.iter_mut().filter(|t| t.entry == "robot_pose") {
        topic.fields[0].unit = Some("rad".to_string());
        topic.fields[0].derived = !recorded;
    }
    std::fs::write(&path, serde_json::to_string(&schema).unwrap()).unwrap();
    tc
}

/// The heading matched with `linear` at `t_s`.
fn heading_at(tc: &TestCache, t_s: f64) -> f64 {
    let view = spec(
        &[CURRENT, "robot_pose.yaw"],
        Some(("vesc1_current", AlignMethod::Linear, None)),
    );
    let b = frame(&query(tc), &view, (0.0, 100.0));
    value_at(&b, "robot_pose.yaw", at(t_s)).expect("a heading")
}

#[test]
fn linear_turns_a_derived_angle_the_short_way() {
    use std::f64::consts::PI;
    let near = |a: f64, b: f64| assert!((a - b).abs() < 1e-9, "{a} is not {b}");
    // From just below pi to just above -pi (a turn of 0.2 rad through pi) and back.
    let tc = headings(&[PI - 0.1, -PI + 0.1, PI - 0.1, PI - 0.3], false);
    near(heading_at(&tc, 2.5), PI - 0.05);
    near(heading_at(&tc, 7.5), -PI + 0.05);
    near(heading_at(&tc, 12.5), -PI + 0.05);
    near(heading_at(&tc, 17.5), PI - 0.05);
    // No wrap between two samples: as any other number.
    near(heading_at(&tc, 25.0), PI - 0.2);
    // At a sample its own value.
    assert_eq!(heading_at(&tc, 10.0), -PI + 0.1);
}

#[test]
fn linear_leaves_a_recorded_angle_a_number() {
    // A joint may turn further than pi, so its values are not wrapped.
    let tc = headings(&[3.0, -3.0], true);
    assert_eq!(heading_at(&tc, 5.0), 0.0);
}
