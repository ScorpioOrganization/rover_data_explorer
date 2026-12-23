//! Replay and the validity of the update history.

use rde_voxels::testing::{HistoryBuilder, blocks_of};
use rde_voxels::{
    BlockKey, InvalidReason, Replay, ReplayObserver, ReplaySummary, UpdateKind, VoxelUpdate,
};

const S: i64 = 1_000_000_000;

#[derive(Default)]
struct Silent;
impl ReplayObserver for Silent {}

fn replay(updates: &[VoxelUpdate]) -> Replay {
    let mut replay = Replay::new();
    for update in updates {
        replay.push(update, &mut Silent);
    }
    replay
}

/// `(t0, t1, reason)` in seconds; a `None` reason is a valid interval.
fn intervals(summary: &ReplaySummary) -> Vec<(i64, i64, Option<InvalidReason>)> {
    summary
        .validity
        .iter()
        .map(|v| {
            assert_eq!(v.valid, v.reason.is_none());
            (v.t0_ns / S, v.t1_ns / S, v.reason)
        })
        .collect()
}

#[test]
fn history_is_valid_from_the_first_full() {
    let mut h = HistoryBuilder::new();
    h.delta(0, 0, &[(0, 0, 0, 1)])
        .delta(S, 1, &[(4, 0, 0, 1)])
        .full(2 * S, 2, &[(8, 0, 0, 1)])
        .delta(3 * S, 3, &[(12, 0, 0, 1)]);
    let r = replay(&h.build());
    assert!(r.is_valid());
    assert_eq!(blocks_of(r.store().blocks()), [(8, 0, 0, 1), (12, 0, 0, 1)]);
    let summary = r.finish(4 * S);
    assert_eq!(
        intervals(&summary),
        [(0, 2, Some(InvalidReason::NoInitialFull)), (2, 4, None)]
    );
    assert_eq!((summary.updates, summary.fulls, summary.deltas), (4, 1, 3));
    assert_eq!(summary.bad_updates, 0);
}

#[test]
fn sequence_gap_breaks_until_next_full() {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[(0, 0, 0, 1)])
        .delta(S, 1, &[(4, 0, 0, 1)])
        .delta(3 * S, 3, &[(8, 0, 0, 1)])
        .delta(4 * S, 4, &[(12, 0, 0, 1)])
        .full(5 * S, 5, &[(16, 0, 0, 1)])
        .delta(6 * S, 6, &[(20, 0, 0, 1)]);
    let updates = h.build();
    let mut r = replay(&updates[..4]);
    assert!(!r.is_valid());
    // Nothing is applied while invalid.
    assert_eq!(r.store().len_blocks(), 2);
    for update in &updates[4..] {
        r.push(update, &mut Silent);
    }
    assert_eq!(
        blocks_of(r.store().blocks()),
        [(16, 0, 0, 1), (20, 0, 0, 1)]
    );
    assert_eq!(
        intervals(&r.finish(7 * S)),
        [
            (0, 1, None),
            (1, 5, Some(InvalidReason::SequenceGap)),
            (5, 7, None)
        ]
    );
}

#[test]
fn new_session_breaks_until_next_full() {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[])
        .delta(S, 1, &[])
        .session(2)
        .delta(2 * S, 0, &[(0, 0, 0, 1)])
        .delta(3 * S, 1, &[])
        .full(4 * S, 2, &[]);
    let summary = replay(&h.build()).finish(5 * S);
    assert_eq!(
        intervals(&summary),
        [
            (0, 1, None),
            (1, 4, Some(InvalidReason::NewSession)),
            (4, 5, None)
        ]
    );
    assert_eq!(summary.validity[0].session, 1);
    assert_eq!(summary.validity[2].session, 2);
    assert_eq!(summary.segments.len(), 2);
}

#[test]
fn no_initial_full_is_invalid_until_the_first_full() {
    let mut h = HistoryBuilder::new();
    for k in 0..10 {
        h.delta((5 + k) * S, k as u64, &[(0, 0, 0, 1)]);
    }
    h.full(15 * S, 10, &[]);
    let summary = replay(&h.build()).finish(20 * S);
    assert_eq!(
        intervals(&summary),
        [(5, 15, Some(InvalidReason::NoInitialFull)), (15, 20, None)]
    );
}

#[test]
fn resolution_change_with_full_is_a_new_segment() {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[])
        .delta(S, 1, &[])
        .resolution(0.04)
        .full(2 * S, 2, &[]);
    let summary = replay(&h.build()).finish(3 * S);
    assert!(summary.validity.iter().all(|v| v.valid));
    let segments: Vec<(i64, i64, f64)> = summary
        .segments
        .iter()
        .map(|s| (s.t0_ns / S, s.t1_ns / S, s.resolution))
        .collect();
    assert_eq!(segments, [(0, 2, 0.02), (2, 3, 0.04)]);
}

#[test]
fn delta_with_other_resolution_is_invalid() {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[])
        .delta(S, 1, &[])
        .resolution(0.04)
        .delta(2 * S, 2, &[(0, 0, 0, 1)]);
    let r = replay(&h.build());
    assert!(!r.is_valid());
    assert_eq!(r.store().len_blocks(), 0);
    assert_eq!(
        intervals(&r.finish(3 * S)),
        [
            (0, 1, None),
            (1, 3, Some(InvalidReason::ResolutionMismatch))
        ]
    );
}

#[test]
fn heartbeats_are_not_gaps() {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[(0, 0, 0, 1)]);
    for k in 1..=100 {
        h.heartbeat(k * S, k as u64);
    }
    let r = replay(&h.build());
    assert!(r.is_valid());
    assert_eq!(r.store().len_blocks(), 1);
    assert_eq!(intervals(&r.finish(101 * S)), [(0, 101, None)]);
}

#[test]
fn corrupt_payload_is_invalid_until_next_full() {
    #[derive(Default)]
    struct Log(Vec<String>);
    impl ReplayObserver for Log {
        fn applied(
            &mut self,
            update: &VoxelUpdate,
            _payload: &[u8],
            _store: &rde_voxels::BlockStore,
            changed: &[BlockKey],
        ) {
            self.0
                .push(format!("applied {} {}", update.sequence, changed.len()));
        }
        fn invalidated(&mut self, t_ns: i64, reason: InvalidReason) {
            self.0.push(format!("invalid {} {reason:?}", t_ns / S));
        }
        fn segment_started(&mut self, segment: &rde_voxels::Segment) {
            self.0.push(format!("segment {}", segment.t0_ns / S));
        }
    }
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[])
        .delta(S, 1, &[(0, 0, 0, 1)])
        .message(2 * S, 2, UpdateKind::Delta, vec![0; 17])
        .delta(3 * S, 3, &[(4, 0, 0, 1)])
        .full(4 * S, 4, &[(8, 0, 0, 1)]);
    let mut replay = Replay::new();
    let mut log = Log::default();
    for update in h.build() {
        replay.push(&update, &mut log);
    }
    assert_eq!(
        log.0,
        [
            "segment 0",
            "applied 0 0",
            "applied 1 1",
            "invalid 1 DecodeError",
            "segment 4",
            // A FULL reports no changed keys: the whole map is new.
            "applied 4 0",
        ]
    );
    let summary = replay.finish(5 * S);
    assert_eq!(summary.bad_updates, 1);
    assert_eq!(
        intervals(&summary),
        [
            (0, 1, None),
            (1, 4, Some(InvalidReason::DecodeError)),
            (4, 5, None)
        ]
    );
}

/// Peak resident set of this process in KiB.
fn vm_hwm_kib() -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .unwrap()
        .lines()
        .find_map(|l| l.strip_prefix("VmHWM:"))
        .unwrap()
        .trim()
        .trim_end_matches(" kB")
        .parse()
        .unwrap()
}

#[test]
fn big_full_decodes_within_budget() {
    // 1280 groups are 40 MiB of payload. Every second voxel of every block is set.
    let mut payload = Vec::with_capacity(1280 * 32_784);
    for g in 0..1280i32 {
        for v in [g % 40, g / 40, 0, 0] {
            payload.extend_from_slice(&v.to_le_bytes());
        }
        for _ in 0..4096 {
            payload.extend_from_slice(&0x5555_5555_5555_5555u64.to_le_bytes());
        }
    }
    assert!(payload.len() >= 40 << 20);
    let mut h = HistoryBuilder::new();
    h.zstd(true).message(0, 0, UpdateKind::Full, payload);
    let updates = h.build();
    drop(h);
    let before = vm_hwm_kib();
    let r = replay(&updates);
    assert!(r.is_valid());
    assert_eq!(r.store().len_blocks(), 1280 * 8192);
    let growth = vm_hwm_kib().saturating_sub(before);
    assert!(growth < 1 << 20, "{growth} KiB");
}
