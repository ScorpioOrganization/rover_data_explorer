//! Topic statistics and timing classes (decision 0014).

use std::path::PathBuf;

use rde_formats::{
    DirSource, FileHeader, FormatRegistry, RawRecord, RecordSink, Source, Value, pick_entries,
    read_entry_from,
};
use rde_ingest::{EntryStats, StatsResult, TimingConfig};
use rde_model::TimingClass;
use rde_schema::{Semantics, TimingRule};

const S: i64 = 1_000_000_000;

fn cfg() -> TimingConfig {
    TimingConfig {
        periodic_hold_factor: 2.5,
        on_change_cv: 1.0,
        outlier_factor: 10.0,
    }
}

fn stats_of(samples: &[(i64, Value)]) -> EntryStats {
    let mut stats = EntryStats::new();
    for (t, v) in samples {
        stats.push(*t, v);
    }
    stats
}

/// Distinct values: the value changes at every sample.
fn distinct(times: &[i64]) -> Vec<(i64, Value)> {
    times
        .iter()
        .enumerate()
        .map(|(i, t)| (*t, Value::Int(i as i64)))
        .collect()
}

fn same(times: &[i64]) -> Vec<(i64, Value)> {
    times.iter().map(|t| (*t, Value::Int(7))).collect()
}

fn secs(list: &[f64]) -> Vec<i64> {
    list.iter().map(|s| (s * S as f64).round() as i64).collect()
}

/// Times from a start and a list of intervals in seconds.
fn times_from(start: i64, intervals: &[f64]) -> Vec<i64> {
    let mut t = start;
    let mut out = vec![t];
    for i in intervals {
        t += (i * S as f64).round() as i64;
        out.push(t);
    }
    out
}

fn assert_no_nan(r: &StatsResult) {
    assert!(r.timing.hold_s.is_finite());
    if let Some(rate) = r.rate_hz {
        assert!(rate.is_finite());
    }
    if let TimingClass::Periodic { median_interval_s } = &r.timing.class {
        assert!(median_interval_s.is_finite());
    }
}

fn periodic_median(r: &StatsResult) -> f64 {
    match &r.timing.class {
        TimingClass::Periodic { median_interval_s } => *median_interval_s,
        other => panic!("expected periodic, got {other:?}"),
    }
}

#[test]
fn regular_1hz_is_periodic() {
    let times: Vec<i64> = (0..60).map(|i| i * S).collect();
    let r = stats_of(&distinct(&times)).finish(None, &cfg(), 60 * S);
    assert_eq!(r.count, 60);
    assert_eq!(
        r.timing.class,
        TimingClass::Periodic {
            median_interval_s: 1.0
        }
    );
    assert_eq!(r.timing.hold_s, 2.5);
    assert_eq!(r.timing.decided_by, "data");
    assert_eq!(r.rate_hz, Some(1.0));
    assert_eq!(r.first_ns, Some(0));
    assert_eq!(r.last_ns, Some(59 * S));
    assert!(r.gaps.is_empty());
    assert_eq!(r.backwards_steps, 0);
}

#[test]
fn quantization_jitter_stays_periodic() {
    let cycle = [0.9, 1.0, 1.1];
    let intervals: Vec<f64> = (0..60).map(|i| cycle[i % 3]).collect();
    let times = times_from(0, &intervals);
    let r = stats_of(&distinct(&times)).finish(None, &cfg(), 100 * S);
    assert_eq!(
        r.timing.class,
        TimingClass::Periodic {
            median_interval_s: 1.0
        }
    );
    assert!(r.gaps.is_empty());
}

#[test]
fn gap_in_2hz_topic() {
    // 2 Hz for 20 samples, then a 60 s silence, then 20 more samples.
    let mut intervals = vec![0.5; 19];
    intervals.push(60.0);
    intervals.extend(vec![0.5; 19]);
    let times = times_from(0, &intervals);
    let a = times[19];
    let r = stats_of(&distinct(&times)).finish(None, &cfg(), times[39] + S);
    assert_eq!(
        r.timing.class,
        TimingClass::Periodic {
            median_interval_s: 0.5
        }
    );
    assert_eq!(r.timing.hold_s, 1.25);
    assert_eq!(r.gaps, vec![(a + 1_250_000_000, a + 60 * S)]);
}

#[test]
fn periodic_with_one_long_outage_stays_periodic() {
    let mut intervals = vec![1.0; 299];
    intervals.push(120.0);
    intervals.extend(vec![1.0; 299]);
    let times = times_from(0, &intervals);
    let r = stats_of(&distinct(&times)).finish(None, &cfg(), times[599] + S);
    assert_eq!(
        r.timing.class,
        TimingClass::Periodic {
            median_interval_s: 1.0
        }
    );
    assert_eq!(r.timing.hold_s, 2.5);
    assert_eq!(r.timing.decided_by, "data");
    assert_eq!(r.gaps.len(), 1);
}

const IRREGULAR: [f64; 7] = [1.0, 9.0, 9.0, 30.0, 2.0, 45.0, 1.0];

#[test]
fn irregular_changing_counter_is_on_change() {
    let times = times_from(0, &IRREGULAR);
    let end = times[7] + 10 * S;
    let r = stats_of(&distinct(&times)).finish(None, &cfg(), end);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "data");
    assert_eq!(r.timing.hold_s, (end - times[0]) as f64 / 1e9);
    assert!(r.gaps.is_empty());
}

#[test]
fn irregular_constant_value_is_periodic() {
    let times = times_from(0, &IRREGULAR);
    let r = stats_of(&same(&times)).finish(None, &cfg(), times[7] + 10 * S);
    assert!(matches!(r.timing.class, TimingClass::Periodic { .. }));
    assert_eq!(r.timing.decided_by, "data");
}

#[test]
fn latched_rule_wins() {
    let r = stats_of(&distinct(&[0, S])).finish(Some(TimingRule::OnChange), &cfg(), 5 * S);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "semantics");
    assert_eq!(r.timing.hold_s, 5.0);
}

#[test]
fn periodic_rule_wins_over_irregular_data() {
    let times = times_from(0, &IRREGULAR);
    let r = stats_of(&distinct(&times)).finish(Some(TimingRule::Periodic), &cfg(), 200 * S);
    assert_eq!(r.timing.decided_by, "semantics");
    // intervals sorted: 1 1 2 9 9 30 45
    assert_eq!(periodic_median(&r), 9.0);
    assert_eq!(r.timing.hold_s, 22.5);
}

#[test]
fn fewer_than_three_samples_on_change() {
    let r = stats_of(&distinct(&[3 * S])).finish(None, &cfg(), 10 * S);
    assert_eq!(r.count, 1);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "data");
    assert_eq!(r.rate_hz, None);
    assert_eq!(r.timing.hold_s, 7.0);

    let r = EntryStats::new().finish(None, &cfg(), 10 * S);
    assert_eq!(r.count, 0);
    assert_eq!(r.first_ns, None);
    assert_eq!(r.last_ns, None);
    assert_eq!(r.rate_hz, None);
    assert_eq!(r.timing.hold_s, 0.0);
    assert_eq!(r.timing.class, TimingClass::OnChange);
}

#[test]
fn two_samples_without_rule_on_change_but_with_rate() {
    let r = stats_of(&distinct(&[0, 2 * S])).finish(None, &cfg(), 10 * S);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.rate_hz, Some(0.5));
}

#[test]
fn periodic_rule_without_intervals_is_on_change() {
    let rule = Some(TimingRule::Periodic);
    let r = EntryStats::new().finish(rule, &cfg(), 10 * S);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "data");
    assert_eq!(r.rate_hz, None);
    assert_eq!(r.timing.hold_s, 0.0);
    assert_no_nan(&r);

    let r = stats_of(&distinct(&[3 * S])).finish(rule, &cfg(), 10 * S);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "data");
    assert_eq!(r.rate_hz, None);
    assert_eq!(r.timing.hold_s, 7.0);
    assert_no_nan(&r);

    // Equal receive times: three samples, no positive interval.
    let r = stats_of(&distinct(&[S, S, S])).finish(rule, &cfg(), 10 * S);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "data");
    assert_no_nan(&r);

    let r = stats_of(&distinct(&[S, S, S])).finish(None, &cfg(), 10 * S);
    assert_eq!(r.count, 3);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "data");
    assert_eq!(r.rate_hz, None);
    assert_eq!(r.timing.hold_s, 9.0);
    assert!(r.gaps.is_empty());
    assert_no_nan(&r);

    // Only backwards steps: no positive interval either.
    let r = stats_of(&distinct(&[3 * S, 2 * S, S])).finish(None, &cfg(), 10 * S);
    assert_eq!(r.backwards_steps, 2);
    assert_eq!(r.timing.class, TimingClass::OnChange);
    assert_eq!(r.timing.decided_by, "data");
    assert_eq!(r.rate_hz, None);
    assert_no_nan(&r);
}

#[test]
fn timing_config_default_values() {
    let d = TimingConfig::default();
    assert_eq!(d.periodic_hold_factor, 2.5);
    assert_eq!(d.on_change_cv, 1.0);
    assert_eq!(d.outlier_factor, 10.0);
}

#[test]
fn backwards_steps_ignored_in_intervals() {
    let times = secs(&[1.0, 2.0, 3.0, 2.5, 4.0, 5.0]);
    let r = stats_of(&distinct(&times)).finish(None, &cfg(), 10 * S);
    assert_eq!(r.backwards_steps, 1);
    assert_eq!(r.count, 6);
    assert_eq!(periodic_median(&r), 1.0);

    // Positive intervals 1, 2, 2 (median 2); with the negative one the median would be 1.5.
    let times = secs(&[0.0, 2.0, 4.0, 1.0, 2.0]);
    let r = stats_of(&distinct(&times)).finish(None, &cfg(), 10 * S);
    assert_eq!(r.backwards_steps, 1);
    assert_eq!(periodic_median(&r), 2.0);
    assert!(r.gaps.is_empty() || r.gaps.iter().all(|(a, b)| a < b));
}

#[test]
fn header_ignored_in_change_detection() {
    // Irregular times and values equal except header.stamp: unchanged, so periodic.
    let times = times_from(0, &IRREGULAR);
    let samples: Vec<(i64, Value)> = times
        .iter()
        .enumerate()
        .map(|(i, t)| {
            let header = Value::Map(vec![("stamp".into(), Value::Int(i as i64))]);
            let data = Value::Map(vec![
                ("header".into(), header),
                ("data".into(), Value::Int(5)),
            ]);
            (*t, data)
        })
        .collect();
    let r = stats_of(&samples).finish(None, &cfg(), times[7] + S);
    assert!(matches!(r.timing.class, TimingClass::Periodic { .. }));

    // The same shape with a changing data field is on change.
    let samples: Vec<(i64, Value)> = times
        .iter()
        .enumerate()
        .map(|(i, t)| {
            let header = Value::Map(vec![("stamp".into(), Value::Int(0))]);
            let data = Value::Map(vec![
                ("header".into(), header),
                ("data".into(), Value::Int(i as i64)),
            ]);
            (*t, data)
        })
        .collect();
    let r = stats_of(&samples).finish(None, &cfg(), times[7] + S);
    assert_eq!(r.timing.class, TimingClass::OnChange);
}

#[test]
fn field_order_does_not_change_the_hash() {
    let times = times_from(0, &IRREGULAR);
    let samples: Vec<(i64, Value)> = times
        .iter()
        .enumerate()
        .map(|(i, t)| {
            let (a, b) = (
                ("a".to_string(), Value::Int(1)),
                ("b".to_string(), Value::Int(2)),
            );
            let fields = if i % 2 == 0 { vec![a, b] } else { vec![b, a] };
            (*t, Value::Map(fields))
        })
        .collect();
    let r = stats_of(&samples).finish(None, &cfg(), times[7] + S);
    assert!(matches!(r.timing.class, TimingClass::Periodic { .. }));
}

struct StatsSink(EntryStats);

impl RecordSink for StatsSink {
    fn header(&mut self, _header: FileHeader) {}

    fn record(&mut self, record: RawRecord) {
        self.0.push(record.recv_ns, &record.value);
    }
}

#[test]
fn timing_case_classes() {
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let expected: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(repo.join("fixtures/generated/timing.expected.json")).unwrap(),
    )
    .unwrap();
    let semantics = Semantics::load(&repo.join("schemas/semantics")).unwrap();
    let registry = FormatRegistry::with_defaults();

    let mut checked = 0;
    for (session, info) in expected["sessions"].as_object().unwrap() {
        if info["kind"] != "dir" || info["listed"] != true {
            continue;
        }
        let source =
            DirSource::open(&repo.join("fixtures/generated/timing").join(session)).unwrap();
        let mut results = Vec::new();
        for entry in pick_entries(&source.entries().unwrap()) {
            let mut sink = StatsSink(EntryStats::new());
            read_entry_from(&entry, source.open(&entry).unwrap(), &registry, &mut sink).unwrap();
            let r = sink.0.finish(
                semantics.timing_rule(&entry.entry_name),
                &TimingConfig::default(),
                i64::MAX / 2,
            );
            results.push((entry.entry_name.clone(), r));
        }
        for (name, r) in results {
            let want = &info["entries"][&name]["expected_timing"];
            let class = match r.timing.class {
                TimingClass::Periodic { .. } => "periodic",
                TimingClass::OnChange => "on_change",
            };
            assert_eq!(class, want["class"], "{name} class");
            match (&r.timing.class, want["median_interval_s"].as_f64()) {
                (TimingClass::Periodic { median_interval_s }, Some(m)) => {
                    assert!((median_interval_s - m).abs() < 0.05, "{name} median");
                }
                (TimingClass::OnChange, None) => {}
                (class, median) => panic!("{name}: {class:?} against {median:?}"),
            }
            assert_eq!(r.timing.decided_by, want["decided_by"], "{name} decided_by");
            assert_eq!(
                r.backwards_steps, want["backwards_steps"],
                "{name} backwards_steps"
            );
            checked += 1;
        }
    }
    assert_eq!(checked, 10);
}
