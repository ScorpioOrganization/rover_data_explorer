//! `timing`: 30 minutes in v3 with every kind of topic timing the ingest has to tell apart
//! (spec "Topic timing", decision 0014), and the class each one must get.
//!
//! | Entry | Behaviour | Class |
//! |---|---|---|
//! | `robot_pose` | 1 Hz, header stamps from a simulation clock (near 0 s) | periodic, semantics |
//! | `ping_2_4_ghz` | 1 Hz | periodic |
//! | `ping_5_ghz` | 1 Hz, the receive clock steps back by 5 s once | periodic |
//! | `vesc2_current` | 2 Hz | periodic |
//! | `machine_resources` | every 3 s | periodic |
//! | `vesc1_temperature` | every 10 s | periodic |
//! | `vesc1_current` | 2 Hz with one silence of 60 s | periodic (the outage is dropped) |
//! | `autonomy_manager_state`, `errors_counter` | on change | on change, semantics |
//! | `vesc3_velocity` | irregular intervals, the value never changes | periodic |
//!
//! Receive times are quantized to 100 ms, so periodic topics jitter by one tick.

use crate::entries::{
    Clock, EntryPlan, Rnd, SECOND_NS, build_entry, data_msg, float32, machine_resources,
    periodic_records, pose_stamped, session_zero, stamp_before, state_msg, uint,
};
use crate::expected::{Case, ExpectedTiming, Session};
use crate::names::NameStyle;
use crate::val::{FormatVersion, Val};

/// Recorded time of the case.
const DURATION_S: f64 = 1800.0;
/// `timing.periodic_hold_factor` is not needed for the class; the other two are.
const ON_CHANGE_CV: f64 = 1.0;
const OUTLIER_FACTOR: f64 = 10.0;
/// zstd level of the entries that would be too big as text (0: plain).
const BIG_LEVEL: i32 = 3;

/// A rule per entry name (the semantics rules of `schemas/semantics/`).
#[derive(Clone, Copy, PartialEq)]
enum Rule {
    Periodic,
    OnChange,
}

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("timing");
    let clock = Clock::random(&mut rnd);
    let mut session = Session::dir(&session_zero(style));
    let start = clock.start_ns;

    let add = |session: &mut Session,
               name: &str,
               full_type: &str,
               level: i32,
               rule: Option<Rule>,
               records: Vec<(i64, Val)>,
               rnd: &mut Rnd| {
        let times: Vec<i64> = records.iter().map(|(t, _)| *t).collect();
        let values: Vec<&Val> = records.iter().map(|(_, v)| v).collect();
        let timing = classify(&times, &values, rule);
        check_trap(name, &times, &values);
        let mut plan = EntryPlan::new(name, FormatVersion::V3, full_type, start)
            .shuffled_records(rnd, records);
        if level > 0 {
            plan = plan.zstd(level);
        }
        let mut built = build_entry(&plan);
        built.expected.expected_timing = Some(timing);
        session.add_entry(name, built);
    };

    // periodic topics
    let times = arrivals(&mut rnd, &clock, 1.0);
    let records = periodic_records(&mut rnd, &times, |r, _, k| {
        // the stamps come from a simulation clock that started at zero
        let stamp = 2 * SECOND_NS + k as i64 * SECOND_NS + r.range(0, 10_000_000);
        pose_stamped(r, stamp, k)
    });
    add(
        &mut session,
        "robot_pose",
        "geometry_msgs/PoseStamped",
        BIG_LEVEL,
        Some(Rule::Periodic),
        records,
        &mut rnd,
    );

    let float_records = |rnd: &mut Rnd, times: &[i64], low: f64, high: f64| {
        periodic_records(rnd, times, |r, _, _| data_msg(float32(r.float(low, high))))
    };
    let times = arrivals(&mut rnd, &clock, 1.0);
    let records = float_records(&mut rnd, &times, 2.0, 30.0);
    add(
        &mut session,
        "ping_2_4_ghz",
        "std_msgs/Float32",
        0,
        None,
        records,
        &mut rnd,
    );

    // the rover clock was corrected by 5 s after 900 samples: later times are 5 s earlier
    let mut times = arrivals(&mut rnd, &clock, 1.0);
    for t in times.iter_mut().skip(900) {
        *t -= 5 * SECOND_NS;
    }
    let records = float_records(&mut rnd, &times, 2.0, 30.0);
    add(
        &mut session,
        "ping_5_ghz",
        "std_msgs/Float32",
        0,
        None,
        records,
        &mut rnd,
    );

    let times = arrivals(&mut rnd, &clock, 0.5);
    let records = float_records(&mut rnd, &times, 0.0, 20.0);
    add(
        &mut session,
        "vesc2_current",
        "std_msgs/Float32",
        0,
        None,
        records,
        &mut rnd,
    );

    let times = arrivals(&mut rnd, &clock, 3.0);
    let records = periodic_records(&mut rnd, &times, |r, t, k| {
        let stamp = stamp_before(r, t);
        machine_resources(r, stamp, k)
    });
    add(
        &mut session,
        "machine_resources",
        "scorpio_interfaces/MachineResources",
        BIG_LEVEL,
        None,
        records,
        &mut rnd,
    );

    let times = arrivals(&mut rnd, &clock, 10.0);
    let records = float_records(&mut rnd, &times, 30.0, 70.0);
    add(
        &mut session,
        "vesc1_temperature",
        "std_msgs/Float32",
        0,
        None,
        records,
        &mut rnd,
    );

    // one silence of 60 s: no sample from 600 s to 660 s after the start
    let times: Vec<i64> = arrivals(&mut rnd, &clock, 0.5)
        .into_iter()
        .filter(|t| {
            let s = (*t - clock.start_ns) as f64 / SECOND_NS as f64;
            !(600.0..660.0).contains(&s)
        })
        .collect();
    let records = float_records(&mut rnd, &times, 0.0, 20.0);
    add(
        &mut session,
        "vesc1_current",
        "std_msgs/Float32",
        0,
        None,
        records,
        &mut rnd,
    );

    // topics that publish when their value changes (latched, so decided by the semantics rule)
    let changes = [
        (0.1, 0),
        (120.0, 1),
        (300.5, 2),
        (301.5, 1),
        (900.0, 4),
        (1500.0, 0),
    ];
    let records = changes
        .iter()
        .map(|&(s, v)| (clock.at_s(s), state_msg(v)))
        .collect();
    add(
        &mut session,
        "autonomy_manager_state",
        "scorpio_interfaces/AutonomyManagerState",
        0,
        Some(Rule::OnChange),
        records,
        &mut rnd,
    );
    let counts = [0.1, 50.2, 51.0, 400.3, 800.0, 1200.5, 1500.1, 1790.0];
    let records = counts
        .iter()
        .enumerate()
        .map(|(k, &s)| (clock.at_s(s), data_msg(uint(k as u64))))
        .collect();
    add(
        &mut session,
        "errors_counter",
        "std_msgs/UInt16",
        0,
        Some(Rule::OnChange),
        records,
        &mut rnd,
    );

    // irregular intervals (0.2 s, now and then 1.8 s) with a value that never changes: the
    // coefficient of variation is above 1 but the value does not change, so it is periodic
    let mut times = Vec::new();
    let mut ticks = 0i64;
    while ticks < (DURATION_S * 10.0) as i64 {
        ticks += if rnd.chance(0.75) { 2 } else { 18 };
        times.push(clock.at(ticks));
    }
    let records = times.iter().map(|&t| (t, data_msg(Val::Int(0)))).collect();
    add(
        &mut session,
        "vesc3_velocity",
        "std_msgs/Int32",
        BIG_LEVEL,
        None,
        records,
        &mut rnd,
    );

    let mut out = Case::new("timing");
    out.sessions.push(session);
    out
}

/// The two entries that exist to catch a wrong rule must keep doing so: the outage of
/// `vesc1_current` must push the variation above the limit unless it is dropped, and
/// `vesc3_velocity` must be irregular (variation above the limit) with a constant value.
fn check_trap(name: &str, times: &[i64], values: &[&Val]) {
    let intervals: Vec<f64> = times
        .windows(2)
        .map(|p| (p[1] - p[0]) as f64 / SECOND_NS as f64)
        .collect();
    match name {
        "vesc1_current" => assert!(variation(&intervals) > 1.5 * ON_CHANGE_CV),
        "vesc3_velocity" => {
            assert!(variation(&intervals) > 1.1 * ON_CHANGE_CV);
            assert!(values.windows(2).all(|p| p[0] == p[1]));
        }
        _ => {}
    }
}

/// Receive times of a topic that arrives every `period_s` seconds with 30 ms of jitter, read at
/// the next tick of the 100 ms clock.
fn arrivals(rnd: &mut Rnd, clock: &Clock, period_s: f64) -> Vec<i64> {
    let phase = rnd.float(0.0, period_s.min(1.0));
    let mut times = Vec::new();
    let mut i = 1u64;
    loop {
        let arrival = phase + i as f64 * period_s + rnd.normal() * 0.03;
        if arrival >= DURATION_S {
            break;
        }
        times.push(clock.at((arrival * 10.0).ceil() as i64));
        i += 1;
    }
    times
}

/// The timing rules of the spec on the records of one entry, in file order.
fn classify(times: &[i64], values: &[&Val], rule: Option<Rule>) -> ExpectedTiming {
    let mut positive = Vec::new();
    let mut backwards = 0u64;
    for pair in times.windows(2) {
        let interval = (pair[1] - pair[0]) as f64 / SECOND_NS as f64;
        if interval > 0.0 {
            positive.push(interval);
        } else if interval < 0.0 {
            backwards += 1;
        }
    }
    let median = median(&positive);
    let periodic = |decided_by: &str| ExpectedTiming {
        class: "periodic".to_string(),
        median_interval_s: median,
        decided_by: decided_by.to_string(),
        backwards_steps: backwards,
    };
    let on_change = |decided_by: &str| ExpectedTiming {
        class: "on_change".to_string(),
        median_interval_s: None,
        decided_by: decided_by.to_string(),
        backwards_steps: backwards,
    };
    match rule {
        Some(Rule::OnChange) => return on_change("semantics"),
        Some(Rule::Periodic) => return periodic("semantics"),
        None => {}
    }
    if times.len() < 3 {
        return on_change("data");
    }
    let median = median.expect("three samples have intervals");
    let kept: Vec<f64> = positive
        .iter()
        .copied()
        .filter(|i| *i <= OUTLIER_FACTOR * median)
        .collect();
    let cv = variation(&kept);
    let changed =
        values.windows(2).filter(|p| p[0] != p[1]).count() as f64 / (values.len() - 1) as f64;
    if cv > ON_CHANGE_CV && changed > 0.5 {
        on_change("data")
    } else {
        periodic("data")
    }
}

/// Coefficient of variation (population standard deviation over the mean).
fn variation(values: &[f64]) -> f64 {
    let mean = values.iter().sum::<f64>() / values.len() as f64;
    let variance = values.iter().map(|i| (i - mean).powi(2)).sum::<f64>() / values.len() as f64;
    variance.sqrt() / mean
}

fn median(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let mid = sorted.len() / 2;
    Some(if sorted.len() % 2 == 1 {
        sorted[mid]
    } else {
        (sorted[mid - 1] + sorted[mid]) / 2.0
    })
}
