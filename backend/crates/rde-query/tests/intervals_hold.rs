//! The pure interval helpers and the sample and hold rule (M2.2).

use rde_model::{Interval, TimingClass, TopicTiming};
use rde_query::test_support::*;
use rde_query::{hold, intervals};

fn iv(t0: i64, t1: i64) -> Interval {
    Interval {
        t0_ns: t0,
        t1_ns: t1,
    }
}

fn ivs(list: &[(i64, i64)]) -> Vec<Interval> {
    list.iter().map(|&(a, b)| iv(a, b)).collect()
}

fn timing_periodic(interval_s: f64) -> TopicTiming {
    TopicTiming {
        class: TimingClass::Periodic {
            median_interval_s: interval_s,
        },
        hold_s: 2.5 * interval_s,
        decided_by: "data".to_string(),
    }
}

fn timing_on_change(hold_s: f64) -> TopicTiming {
    TopicTiming {
        class: TimingClass::OnChange,
        hold_s,
        decided_by: "data".to_string(),
    }
}

#[test]
fn normalize_merges_touching() {
    let out = intervals::normalize(ivs(&[(10, 12), (5, 8), (0, 5), (11, 11)]));
    assert_eq!(out, ivs(&[(0, 8), (10, 12)]));
}

#[test]
fn normalize_merges_overlapping_and_contained() {
    let out = intervals::normalize(ivs(&[(0, 10), (2, 3), (8, 15), (20, 19)]));
    assert_eq!(out, ivs(&[(0, 15)]));
}

#[test]
fn subtract_and_intersect() {
    assert_eq!(
        intervals::subtract(&ivs(&[(0, 10)]), &ivs(&[(2, 3), (5, 6)])),
        ivs(&[(0, 2), (3, 5), (6, 10)])
    );
    assert_eq!(
        intervals::intersect(&ivs(&[(0, 10)]), &ivs(&[(5, 20)])),
        ivs(&[(5, 10)])
    );
    assert_eq!(
        intervals::intersect(&ivs(&[(0, 4), (6, 10)]), &ivs(&[(2, 8)])),
        ivs(&[(2, 4), (6, 8)])
    );
    assert_eq!(
        intervals::subtract(&ivs(&[(0, 4), (6, 10)]), &ivs(&[(-5, 7)])),
        ivs(&[(7, 10)])
    );
    assert_eq!(intervals::subtract(&ivs(&[(0, 4)]), &[]), ivs(&[(0, 4)]));
    assert!(intervals::intersect(&ivs(&[(0, 4)]), &[]).is_empty());
}

#[test]
fn clip_total_and_drop() {
    assert_eq!(
        intervals::clip(&ivs(&[(0, 4), (6, 10), (12, 14)]), iv(2, 12)),
        ivs(&[(2, 4), (6, 10)])
    );
    assert_eq!(intervals::total_ns(&ivs(&[(0, 4), (6, 10)])), 8);
}

#[test]
fn drop_shorter_than_keeps_equal_length() {
    let list = ivs(&[(0, 5), (10, 20)]);
    assert_eq!(intervals::drop_shorter_than(&list, 5), list);
    assert_eq!(intervals::drop_shorter_than(&list, 6), ivs(&[(10, 20)]));
}

#[test]
fn hold_ns_is_hold_s_for_periodic_only() {
    assert_eq!(hold::hold_ns(&timing_periodic(0.5)), Some(1_250_000_000));
    assert_eq!(hold::hold_ns(&timing_on_change(590.0)), None);
}

#[test]
fn periodic_silent_topic_holds_only_hold_s() {
    // interval 0.5 s -> hold 1.25 s; samples at 0, 0.5, 1.0 then nothing until session end 600 s
    assert_eq!(
        hold::sample_ends(
            &[at(0.0), at(0.5), at(1.0)],
            &timing_periodic(0.5),
            at(600.0) + 1
        ),
        vec![at(0.5), at(1.0), at(2.25)]
    );
}

#[test]
fn on_change_topic_holds_until_next_or_session_end() {
    assert_eq!(
        hold::sample_ends(
            &[at(10.0), at(180.0)],
            &timing_on_change(590.0),
            at(600.0) + 1
        ),
        vec![at(180.0), at(600.0) + 1]
    );
}

#[test]
fn periodic_hold_is_cut_at_session_end() {
    assert_eq!(
        hold::sample_ends(&[at(599.0)], &timing_periodic(1.0), at(600.0) + 1),
        vec![at(600.0) + 1]
    );
}

#[test]
fn duplicate_timestamps_last_sample_wins() {
    assert_eq!(
        hold::sample_ends(
            &[at(1.0), at(1.0), at(2.0)],
            &timing_periodic(1.0),
            at(600.0) + 1
        ),
        vec![at(1.0), at(2.0), at(4.5)]
    );
}

#[test]
fn session_end_is_exclusive_end_ns() {
    let tc = build_session(600.0, vec![], vec![]);
    let q = rde_query::SessionQuery::open(&tc.cache).unwrap();
    assert_eq!(hold::session_end_ns(q.schema()), at(600.0) + 1);
}
