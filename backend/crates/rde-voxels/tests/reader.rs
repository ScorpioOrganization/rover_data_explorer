//! Answers from a voxel cache.

use std::collections::BTreeSet;

use rde_voxels::testing::HistoryBuilder;
use rde_voxels::{
    BlockStore, CropBox, CropMode, InvalidReason, StateError, StateQuery, VoxelConfig, VoxelReader,
    build,
};

const S: i64 = 1_000_000_000;
/// `n` of a history break record.
const BREAK: u32 = u32::MAX;

fn reader(history: &HistoryBuilder) -> (tempfile::TempDir, VoxelReader) {
    let dir = tempfile::tempdir().unwrap();
    let updates = history.build().into_iter().map(Ok);
    build(updates, dir.path(), "v", &VoxelConfig::default()).unwrap();
    let reader = VoxelReader::open(dir.path(), "v").unwrap();
    (dir, reader)
}

fn voxels(full: &[u8]) -> BTreeSet<[i32; 3]> {
    let mut store = BlockStore::new();
    store.replace_full(full).unwrap();
    store
        .blocks()
        .flat_map(|(k, mask)| {
            (0..32)
                .filter(move |bit| mask >> bit & 1 == 1)
                .map(move |bit: i32| [k.x + (bit & 3), k.y + (bit >> 2 & 3), k.z + (bit >> 4)])
        })
        .collect()
}

fn query(t_ns: i64) -> StateQuery {
    StateQuery {
        t_ns,
        lod: 0,
        crop: None,
        seen: None,
    }
}

/// `(t_ns, n)` of every record.
fn records(bytes: &[u8]) -> Vec<(i64, u32)> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        let t = i64::from_le_bytes(bytes[at..at + 8].try_into().unwrap());
        let n = u32::from_le_bytes(bytes[at + 8..at + 12].try_into().unwrap());
        out.push((t, n));
        at += 12 + if n == BREAK { 0 } else { 16 * n as usize };
    }
    out
}

fn invalid_reason(result: Result<rde_voxels::StateAt, StateError>) -> InvalidReason {
    match result {
        Err(StateError::Invalid(v)) => v.reason.unwrap(),
        other => panic!("{other:?}"),
    }
}

/// Valid from 0 s, broken after 2 s, valid again from 6 s.
fn gapped() -> HistoryBuilder {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[(0, 0, 0, 1)])
        .delta(S, 1, &[(4, 0, 0, 1)])
        .delta(2 * S, 2, &[(8, 0, 0, 1)])
        .delta(5 * S, 4, &[(12, 0, 0, 1)])
        .full(6 * S, 5, &[(16, 0, 0, 1)])
        .delta(7 * S, 6, &[(20, 0, 0, 1)]);
    h
}

#[test]
fn state_before_first_full_is_invalid() {
    let mut h = HistoryBuilder::new();
    h.delta(0, 0, &[(0, 0, 0, 1)]).full(10 * S, 1, &[]);
    let (_dir, reader) = reader(&h);
    assert_eq!(
        invalid_reason(reader.state_at(&query(5 * S))),
        InvalidReason::NoInitialFull
    );
    assert_eq!(reader.state_at(&query(-S)), Err(StateError::NoData));
    assert_eq!(reader.state_at(&query(20 * S)), Err(StateError::NoData));
}

#[test]
fn state_inside_gap_is_invalid() {
    let (_dir, reader) = reader(&gapped());
    assert_eq!(
        invalid_reason(reader.state_at(&query(4 * S))),
        InvalidReason::SequenceGap
    );
    let state = reader.state_at(&query(S)).unwrap();
    assert_eq!(
        (state.t_ns, state.session, state.sequence, state.voxels),
        (S, 1, 1, 2)
    );
}

#[test]
fn crop_inside_and_outside_partition_the_state() {
    let mut h = HistoryBuilder::new();
    // Voxels (0, 0, 0) and (50, 0, 0): x = 0.0 m and 1.0 m.
    h.full(0, 0, &[(0, 0, 0, 1), (48, 0, 0, 1 << 2)]);
    let (_dir, reader) = reader(&h);
    let area = CropBox {
        min: [0.9, -1.0, -1.0],
        max: [1.1, 1.0, 1.0],
    };
    let cropped = |mode| {
        let q = StateQuery {
            crop: Some((area.clone(), mode)),
            ..query(0)
        };
        let state = reader.state_at(&q).unwrap();
        let got = voxels(&state.full_bytes);
        assert_eq!(state.voxels, got.len() as u64);
        got
    };
    assert_eq!(cropped(CropMode::Inside), BTreeSet::from([[50, 0, 0]]));
    assert_eq!(cropped(CropMode::Outside), BTreeSet::from([[0, 0, 0]]));
}

/// A FULL of most blocks of a grid around the origin, then a DELTA that replaces, clears and
/// adds some and leaves others alone.
fn grid() -> HistoryBuilder {
    let (mut first, mut later) = (Vec::new(), Vec::new());
    let mut i = 0_u32;
    for x in -20..20 {
        for y in -3..3 {
            for z in -40..40 {
                let (x, y, z) = (4 * x, 4 * y, 2 * z);
                let mask = i.wrapping_mul(0x9e37_79b9) | 1;
                match i % 5 {
                    0 => {
                        first.push((x, y, z, mask));
                        later.push((x, y, z, !mask | 2));
                    }
                    1 => {
                        first.push((x, y, z, mask));
                        later.push((x, y, z, 0));
                    }
                    4 => later.push((x, y, z, mask)),
                    _ => first.push((x, y, z, mask)),
                }
                i += 1;
            }
        }
    }
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &first).delta(S, 1, &later);
    h
}

#[test]
fn an_inside_crop_is_the_cut_of_the_whole_state() {
    let (_dir, reader) = reader(&grid());
    // meters; faces through negative coordinates, on block borders, on group borders (1.28 m)
    // and through voxel centres
    let boxes = [
        ([-1.28, -0.24, -1.28], [0.0, 0.24, 0.0]),
        ([-0.09, -0.09, -0.09], [0.07, 0.11, 0.05]),
        ([-0.16, -0.08, -0.08], [0.16, 0.08, 0.04]),
        ([-1.6, -0.24, -1.6], [-1.0, 0.0, -1.2]),
        ([1.19, -0.05, -0.05], [1.33, 0.05, 1.29]),
    ];
    for lod in [0, 1] {
        for t_ns in [0, S] {
            let whole = reader.state_at(&StateQuery { lod, ..query(t_ns) }).unwrap();
            let mut store = BlockStore::new();
            store.replace_full(&whole.full_bytes).unwrap();
            for (min, max) in boxes {
                let area = CropBox { min, max };
                let crop = Some((area, CropMode::Inside));
                let got = reader
                    .state_at(&StateQuery {
                        lod,
                        crop: crop.clone(),
                        ..query(t_ns)
                    })
                    .unwrap();
                let want = store.to_full_bytes(whole.resolution, crop).unwrap();
                let what = format!("lod {lod}, t {t_ns}, {min:?} to {max:?}");
                assert_eq!(got.voxels, voxels(&want).len() as u64, "{what}");
                assert!(got.voxels > 0, "{what}");
                assert!(got.full_bytes == want, "{what}");
            }
        }
    }
}

/// Voxel (0, 0, 0) set at 5 s, cleared at 8 s, set again at 20 s; voxel (4, 0, 0) set at 12 s.
fn timed() -> HistoryBuilder {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[])
        .delta(5 * S, 1, &[(0, 0, 0, 1)])
        .delta(8 * S, 2, &[(0, 0, 0, 0)])
        .delta(12 * S, 3, &[(4, 0, 0, 1)])
        .delta(20 * S, 4, &[(0, 0, 0, 1)]);
    h
}

#[test]
fn first_seen_is_the_earliest_time_and_survives_removal() {
    let (_dir, reader) = reader(&timed());
    for (t, present) in [(6, true), (10, false), (20, true)] {
        let probe = reader.probe(t * S, [0.01, 0.01, 0.01], 0).unwrap();
        assert_eq!(
            (probe.present, probe.first_seen_ns),
            (present, Some(5 * S)),
            "{t} s"
        );
    }
}

#[test]
fn first_seen_filter_selects_a_time_bucket() {
    let (_dir, reader) = reader(&timed());
    let bucket = |from, to| {
        let q = StateQuery {
            seen: Some((from, to)),
            ..query(20 * S)
        };
        voxels(&reader.state_at(&q).unwrap().full_bytes)
    };
    assert_eq!(bucket(0, 10), BTreeSet::from([[0, 0, 0]]));
    assert_eq!(bucket(10, 20), BTreeSet::from([[4, 0, 0]]));
    assert_eq!(bucket(0, 5), BTreeSet::new());
    // A coarse voxel was seen when its first fine voxel was.
    let q = StateQuery {
        lod: 1,
        seen: Some((0, 10)),
        ..query(20 * S)
    };
    let coarse = voxels(&reader.state_at(&q).unwrap().full_bytes);
    assert_eq!(coarse, BTreeSet::from([[0, 0, 0]]));
}

#[test]
fn deltas_mark_history_breaks() {
    let (_dir, gap) = reader(&gapped());
    let chunk = gap.deltas(0, 10 * S, 0, usize::MAX).unwrap();
    assert!(!chunk.truncated);
    assert_eq!(
        records(&chunk.bytes),
        [
            (S, 1),
            (2 * S, 1),
            // The gap, and the FULL that ends it.
            (2 * S, BREAK),
            (6 * S, BREAK),
            (7 * S, 1),
        ]
    );
    // Cut after whole times only, so going on from the last one loses nothing.
    let chunk = gap.deltas(0, 10 * S, 0, 30).unwrap();
    assert!(chunk.truncated);
    assert_eq!(records(&chunk.bytes), [(S, 1)]);

    // A FULL inside a segment replaces the map, so it is a break too.
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[])
        .delta(S, 1, &[(0, 0, 0, 1)])
        .full(2 * S, 2, &[])
        .delta(3 * S, 3, &[(0, 0, 0, 1)]);
    let (_dir, synced) = reader(&h);
    let chunk = synced.deltas(0, 3 * S, 1, usize::MAX).unwrap();
    assert_eq!(records(&chunk.bytes), [(S, 1), (2 * S, BREAK), (3 * S, 1)]);
}

#[test]
fn final_state_is_the_end_of_the_last_valid_segment() {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[(0, 0, 0, 1)])
        .delta(S, 1, &[(4, 0, 0, 1)])
        // A gap, and no FULL any more.
        .delta(5 * S, 9, &[(8, 0, 0, 1)]);
    let (_dir, reader) = reader(&h);
    let state = reader.final_state(0, None).unwrap();
    assert_eq!(
        voxels(&state.full_bytes),
        BTreeSet::from([[0, 0, 0], [4, 0, 0]])
    );
    assert_eq!((state.t_ns, state.sequence), (S, 1));
    let coarse = reader.final_state(1, None).unwrap();
    assert_eq!(
        voxels(&coarse.full_bytes),
        BTreeSet::from([[0, 0, 0], [1, 0, 0]])
    );
    let info = reader.info();
    assert_eq!(info.levels, [0.02, 0.08, 0.32]);
    assert_eq!(info.voxels_per_level, [2, 2, 1]);
    assert_eq!(info.extent.min, [0.0, 0.0, 0.0]);
    assert_eq!(info.extent.max, [0.1, 0.02, 0.02]);
    assert_eq!(info.segments, reader.segments());
}

#[test]
fn probe_reports_presence_and_first_seen() {
    let (_dir, reader) = reader(&timed());
    let at = |t: i64, x: f64| reader.probe(t * S, [x, 0.0, 0.0], 0).unwrap();
    let probe = at(20, 0.09);
    assert_eq!(
        (probe.present, probe.first_seen_ns, probe.resolution),
        (true, Some(12 * S), 0.02)
    );
    // Not seen yet at 10 s.
    assert_eq!(at(10, 0.09).first_seen_ns, None);
    assert!(!at(20, 1.0).present);
    assert!(matches!(
        reader.probe(-S, [0.0; 3], 0),
        Err(StateError::NoData)
    ));
}

#[test]
fn a_probe_finds_what_the_map_holds() {
    let mut h = HistoryBuilder::new();
    // blocks at both sides of 0, each with its first and its last voxel
    let ends = 1 | 1 << 31;
    h.full(0, 0, &[(0, 0, 0, ends), (-4, -4, -2, ends)]).delta(
        S,
        1,
        &[(4, 0, 0, ends), (-4, 0, 0, ends)],
    );
    let (_dir, reader) = reader(&h);
    let map = voxels(&reader.state_at(&query(S)).unwrap().full_bytes);
    assert_eq!(map.len(), 8);
    for x in -6..10 {
        for y in -6..6 {
            for z in -4..4 {
                // near both ends of the voxel
                for inside in [0.05, 0.95] {
                    let at = [x, y, z].map(|c| (f64::from(c) + inside) * 0.02);
                    let probe = reader.probe(S, at, 0).unwrap();
                    assert_eq!(probe.present, map.contains(&[x, y, z]), "{at:?}");
                }
            }
        }
    }
}

#[test]
fn voxels_of_the_first_map_of_a_segment_are_seen_at_its_start() {
    let mut h = HistoryBuilder::new();
    h.full(10 * S, 0, &[(0, 0, 0, 1), (4, 0, 0, 1)])
        .delta(13 * S, 1, &[(0, 0, 0, 0)])
        // A FULL of the same segment: (4, 0, 0) goes, (8, 0, 0) is new.
        .full(15 * S, 2, &[(8, 0, 0, 1)])
        .delta(20 * S, 3, &[(4, 0, 0, 1)]);
    let (_dir, reader) = reader(&h);
    let first = |x: f64| {
        reader
            .probe(20 * S, [x, 0.0, 0.0], 0)
            .unwrap()
            .first_seen_ns
    };
    assert_eq!(first(0.01), Some(10 * S));
    assert_eq!(first(0.09), Some(10 * S));
    assert_eq!(first(0.17), Some(15 * S));
    assert_eq!(first(0.25), None);
    let q = StateQuery {
        seen: Some((0, 1)),
        ..query(20 * S)
    };
    let state = reader.state_at(&q).unwrap();
    assert_eq!(voxels(&state.full_bytes), BTreeSet::from([[4, 0, 0]]));
    let coarse = reader.state_at(&StateQuery { lod: 1, ..q }).unwrap();
    assert_eq!(voxels(&coarse.full_bytes), BTreeSet::from([[1, 0, 0]]));
}
