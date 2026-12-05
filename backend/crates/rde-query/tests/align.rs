//! Alignment of fields of several topics onto a base topic's times (M2.3).

use rde_model::{Align, AlignMethod, ViewSpec};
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
