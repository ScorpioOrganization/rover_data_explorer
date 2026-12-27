//! The coarser levels of a voxel map.

use std::collections::BTreeSet;

use rde_voxels::testing::{Block, HistoryBuilder, delta_payload, full_payload};
use rde_voxels::{BlockStore, Downsampler, StateQuery, VoxelConfig, VoxelReader, build};

const S: i64 = 1_000_000_000;

/// The voxels of a FULL payload.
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

fn reader(history: &HistoryBuilder, config: &VoxelConfig) -> (tempfile::TempDir, VoxelReader) {
    let dir = tempfile::tempdir().unwrap();
    let updates = history.build().into_iter().map(Ok);
    build(updates, dir.path(), "v", config).unwrap();
    let reader = VoxelReader::open(dir.path(), "v").unwrap();
    (dir, reader)
}

fn query(t_ns: i64, lod: u8) -> StateQuery {
    StateQuery {
        t_ns,
        lod,
        crop: None,
        seen: None,
    }
}

#[test]
fn lod1_matches_a_hand_computed_downsample() {
    // Voxels (0, 0, 0) and (1, 1, 1): bits 0 and 1 | 1 << 2 | 1 << 4.
    let mut down = Downsampler::new(4, 1);
    down.replace_full(&full_payload(&[(0, 0, 0, 1 | 1 << 21)]))
        .unwrap();
    assert_eq!(voxels(&down.all().unwrap()), BTreeSet::from([[0, 0, 0]]));
    assert_eq!(down.take_changes(), delta_payload(&[(0, 0, 0, 1)]));
    // One of the two goes: the coarse voxel stays. Both go: it is cleared.
    down.apply_blocks(&delta_payload(&[(0, 0, 0, 1)])).unwrap();
    assert!(down.take_changes().is_empty());
    down.apply_blocks(&delta_payload(&[(0, 0, 0, 0)])).unwrap();
    assert_eq!(down.take_changes(), delta_payload(&[(0, 0, 0, 0)]));
    assert!(down.all().unwrap().is_empty());
}

#[test]
fn lod2_uses_size_16() {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[(16, 0, 0, 1)]);
    let (_dir, reader) = reader(&h, &VoxelConfig::default());
    let state = reader.state_at(&query(0, 2)).unwrap();
    assert_eq!(voxels(&state.full_bytes), BTreeSet::from([[1, 0, 0]]));
    assert_eq!((state.resolution, state.lod, state.voxels), (0.32, 2, 1));
}

#[test]
fn lod_state_equals_downsample_of_lod0_state() {
    let mut seed = 0x2545_f491_4f6c_dd1d_u64;
    let mut random = move |n: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n) as i32
    };
    let mut blocks = |count: usize| -> Vec<Block> {
        (0..count)
            .map(|_| {
                let x = 4 * (random(40) - 20);
                let y = 4 * (random(10) - 5);
                let z = 2 * (random(40) - 20);
                // A third of the blocks are cleared.
                let mask = if random(3) == 0 {
                    0
                } else {
                    1 << random(32) | 1 << random(32)
                };
                (x, y, z, mask)
            })
            .collect()
    };
    let mut h = HistoryBuilder::new();
    let mut first: Vec<Block> = blocks(300);
    first.retain(|b| b.3 != 0);
    first.sort_unstable();
    first.dedup_by_key(|b| (b.0, b.1, b.2));
    h.full(0, 0, &first);
    for s in 1..20 {
        h.delta(s * S, s as u64, &blocks(200));
    }
    let config = VoxelConfig {
        keyframe_period_s: 6.0,
        ..VoxelConfig::default()
    };
    let (_dir, reader) = reader(&h, &config);
    for s in 0..20 {
        let fine = voxels(&reader.state_at(&query(s * S, 0)).unwrap().full_bytes);
        for (lod, size) in [(1, 4), (2, 16)] {
            let want: BTreeSet<[i32; 3]> =
                fine.iter().map(|v| v.map(|c| c.div_euclid(size))).collect();
            let state = reader.state_at(&query(s * S, lod)).unwrap();
            assert_eq!(voxels(&state.full_bytes), want, "lod {lod} at {s} s");
        }
    }
}

#[test]
fn levels_finer_than_the_segment_collapse() {
    let mut h = HistoryBuilder::new();
    h.resolution(0.04).full(0, 0, &[(0, 0, 0, 1)]);
    let (_dir, reader) = reader(&h, &VoxelConfig::default());
    assert_eq!(reader.levels(0), [0.04, 0.08, 0.32]);
    assert_eq!(reader.state_at(&query(0, 1)).unwrap().resolution, 0.08);
}

#[test]
fn a_level_that_is_no_multiple_of_the_native_edge_is_refused() {
    let mut h = HistoryBuilder::new();
    h.resolution(0.05).full(0, 0, &[(0, 0, 0, 1)]);
    let config = VoxelConfig {
        lod_levels: vec![0.02, 0.08],
        ..VoxelConfig::default()
    };
    let dir = tempfile::tempdir().unwrap();
    let updates = h.build().into_iter().map(Ok);
    let report = build(updates, dir.path(), "v", &config).unwrap();
    assert_eq!(report.levels_left_out, [0.08]);
    let reader = VoxelReader::open(dir.path(), "v").unwrap();
    assert_eq!(reader.levels(0), [0.05]);
}

#[test]
fn probe_of_a_coarse_level_answers_for_the_coarse_voxel() {
    // At 0 s the fine voxel (0, 0, 0), at 5 s also (3, 3, 0): both in the 0.08 m voxel (0, 0, 0),
    // whose centre (0.04 m) holds neither.
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[(0, 0, 0, 1)]);
    h.delta(5 * S, 1, &[(0, 0, 0, 1 | 1 << 15), (4, 0, 0, 1)]);
    let (_dir, reader) = reader(&h, &VoxelConfig::default());
    let centre = [0.04, 0.04, 0.04];
    assert!(!reader.probe(5 * S, centre, 0).unwrap().present);
    let coarse = reader.probe(5 * S, centre, 1).unwrap();
    assert_eq!(
        (coarse.present, coarse.first_seen_ns, coarse.resolution),
        (true, Some(0), 0.08)
    );
    // The next coarse voxel was first set at 5 s.
    let next = [0.12, 0.04, 0.04];
    let later = reader.probe(5 * S, next, 1).unwrap();
    assert_eq!((later.present, later.first_seen_ns), (true, Some(5 * S)));
    let before = reader.probe(4 * S, next, 1).unwrap();
    assert_eq!((before.present, before.first_seen_ns), (false, None));
    assert!(reader.probe(5 * S, centre, 7).is_err());
}
