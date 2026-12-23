//! The voxel cache: keyframes, the delta file and the index.

use std::fs::File;

use arrow::datatypes::DataType;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_voxels::testing::{Block, HistoryBuilder, delta_payload};
use rde_voxels::{
    BlockStore, BuildReport, Replay, ReplayObserver, VoxelConfig, VoxelIndex, VoxelUpdate, build,
    voxel_dir,
};

const S: i64 = 1_000_000_000;
const ENTRY: &str = "voxels";

struct Silent;
impl ReplayObserver for Silent {}

/// A built cache in a temp dir.
struct Built {
    dir: tempfile::TempDir,
    report: BuildReport,
}

impl Built {
    fn index(&self) -> VoxelIndex {
        VoxelIndex::open(&voxel_dir(self.dir.path(), ENTRY)).unwrap()
    }

    /// The times in seconds of the LOD 0 keyframes, one per file in `keyframes/`.
    fn keyframe_seconds(&self) -> Vec<i64> {
        let mut times: Vec<i64> =
            std::fs::read_dir(voxel_dir(self.dir.path(), ENTRY).join("keyframes"))
                .unwrap()
                .map(|f| {
                    let name = f.unwrap().file_name().into_string().unwrap();
                    name.strip_suffix(".bin.zst").unwrap().parse().unwrap()
                })
                .collect();
        times.sort_unstable();
        times.into_iter().map(|t| t / S).collect()
    }
}

fn built(updates: Vec<VoxelUpdate>, config: &VoxelConfig) -> Built {
    let dir = tempfile::tempdir().unwrap();
    let report = build(updates.into_iter().map(Ok), dir.path(), ENTRY, config).unwrap();
    Built { dir, report }
}

fn config(keyframe_period_s: f64, keyframe_changed_blocks: u64) -> VoxelConfig {
    VoxelConfig {
        keyframe_period_s,
        keyframe_changed_blocks,
        ..VoxelConfig::default()
    }
}

/// `count` blocks in a row, all with `mask`.
fn row(count: i32, mask: u32) -> Vec<Block> {
    (0..count).map(|i| (4 * i, 0, 0, mask)).collect()
}

/// A FULL at 0 s, then one DELTA of one block each second up to `last_s`.
fn steady(last_s: i64) -> Vec<VoxelUpdate> {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[(0, 0, 0, 1)]);
    for s in 1..=last_s {
        h.delta(s * S, s as u64, &[(4, 0, 0, s as u32)]);
    }
    h.build()
}

#[test]
fn keyframe_written_every_keyframe_period() {
    let cache = built(steady(600), &config(120.0, u64::MAX));
    assert_eq!(cache.keyframe_seconds(), [0, 120, 240, 360, 480, 600]);
    assert_eq!(cache.report.keyframes, 6);
    assert_eq!(
        (
            cache.report.updates,
            cache.report.fulls,
            cache.report.deltas
        ),
        (601, 1, 600)
    );
    assert_eq!(cache.report.final_blocks, 2);
}

#[test]
fn keyframe_written_after_changed_blocks_threshold() {
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[]);
    for s in 1..=5 {
        h.delta(s * S, s as u64, &row(400, s as u32));
    }
    let cache = built(h.build(), &config(3600.0, 1000));
    // 1200 changed blocks after the third DELTA; the count starts again from there.
    assert_eq!(cache.keyframe_seconds(), [0, 3]);
}

#[test]
fn no_keyframes_inside_invalid_intervals() {
    let mut h = HistoryBuilder::new();
    h.delta(0, 0, &[(0, 0, 0, 1)]).full(10 * S, 1, &row(1, 1));
    // Sequence 2 is missing at 20 s; DELTAs go on for 30 s before the next FULL.
    h.delta(20 * S, 3, &row(1, 2));
    for s in 21..50 {
        h.delta(s * S, (s - 17) as u64, &row(1, s as u32));
    }
    h.full(50 * S, 33, &row(1, 3)).heartbeat(60 * S, 34);
    let cache = built(h.build(), &config(5.0, u64::MAX));
    assert_eq!(cache.keyframe_seconds(), [10, 50, 60]);
    let index = cache.index();
    for s in [0, 9, 15, 30, 49] {
        assert_eq!(index.keyframe_at(0, s * S), None, "{s} s");
    }
}

#[test]
fn keyframe_at_returns_the_latest_not_after_t() {
    let cache = built(steady(30), &config(10.0, u64::MAX));
    let index = cache.index();
    let at = |t_ns: i64| index.keyframe_at(0, t_ns).map(|k| k.t_ns / S);
    assert_eq!(at(-1), None);
    assert_eq!(at(0), Some(0));
    assert_eq!(at(10 * S - 1), Some(0));
    assert_eq!(at(10 * S), Some(10));
    assert_eq!(at(29 * S), Some(20));
    assert_eq!(at(30 * S), Some(30));
    // The history ends with its last message.
    assert_eq!(at(31 * S), None);
    // There is no level 3.
    assert_eq!(index.keyframe_at(3, 10 * S), None);
}

#[test]
fn deltas_between_is_half_open() {
    let cache = built(steady(10), &config(3600.0, u64::MAX));
    let index = cache.index();
    let between = |t0: i64, t1: i64| -> Vec<i64> {
        index
            .deltas_between(0, t0, t1)
            .iter()
            .map(|d| d.t_ns / S)
            .collect()
    };
    assert_eq!(between(2 * S, 5 * S), [3, 4, 5]);
    assert_eq!(between(2 * S, 2 * S), [] as [i64; 0]);
    assert_eq!(between(5 * S, 2 * S), [] as [i64; 0]);
    assert_eq!(between(2 * S - 1, 2 * S), [2]);
    assert_eq!(between(9 * S, 100 * S), [10]);
    assert!(index.deltas_between(3, 0, 10 * S).is_empty());
}

struct Random(u64);

impl Random {
    fn below(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % n
    }

    fn blocks(&mut self, count: u64) -> Vec<Block> {
        (0..count)
            .map(|_| {
                (
                    4 * (self.below(40) as i32 - 20),
                    4 * (self.below(4) as i32),
                    2 * (self.below(4) as i32),
                    self.below(4) as u32,
                )
            })
            .collect()
    }
}

#[test]
fn state_from_keyframe_and_deltas_equals_full_replay() {
    let mut random = Random(0x1234_5678_9abc_def1);
    let mut h = HistoryBuilder::new();
    let (mut sequence, mut session) = (0, 1);
    for s in 0..200 {
        sequence += 1;
        match random.below(40) {
            0 => sequence += 1,
            1 => {
                session += 1;
                h.session(session);
            }
            _ => {}
        }
        h.zstd(random.below(2) == 0);
        let count = random.below(30);
        if s == 0 || random.below(12) == 0 {
            // FULLs also in the middle of a segment.
            let mut blocks = random.blocks(count);
            blocks.retain(|b| b.3 != 0);
            blocks.sort_unstable();
            blocks.dedup_by_key(|b| (b.0, b.1, b.2));
            h.full(s * S, sequence, &blocks);
        } else {
            h.delta(s * S, sequence, &random.blocks(count));
        }
    }
    let updates = h.build();
    let cache = built(updates.clone(), &config(17.0, 150));
    let index = cache.index();

    let mut whole = Replay::new();
    for update in &updates {
        whole.push(update, &mut Silent);
    }
    let validity = whole.finish(199 * S + 1).validity;
    assert_eq!(cache.report.validity, validity);
    assert_eq!(index.validity(), validity);
    assert!(validity.iter().any(|v| !v.valid), "the history has breaks");

    let (mut compared, mut tries) = (0, 0);
    while compared < 30 {
        tries += 1;
        assert!(tries < 1000);
        let t_ns = random.below(199) as i64 * S + random.below(2) as i64 * (S / 2);
        let valid = validity
            .iter()
            .any(|v| v.valid && v.t0_ns <= t_ns && t_ns < v.t1_ns);
        let Some(keyframe) = index.keyframe_at(0, t_ns) else {
            assert!(!valid, "no keyframe at {t_ns}");
            continue;
        };
        assert!(valid, "a keyframe at the invalid time {t_ns}");
        let mut got = BlockStore::new();
        got.replace_full(&index.read_keyframe(&keyframe).unwrap())
            .unwrap();
        for delta in index.deltas_between(0, keyframe.t_ns, t_ns) {
            got.apply_delta(&index.read_delta(&delta).unwrap()).unwrap();
        }
        let mut want = Replay::new();
        for update in updates.iter().filter(|u| u.t_ns <= t_ns) {
            want.push(update, &mut Silent);
        }
        assert_eq!(&got, want.store(), "state at {t_ns}");
        compared += 1;
    }
}

#[test]
fn deltas_file_records_round_trip() {
    let payloads = [row(3, 1), Vec::new(), row(5, 7)];
    let mut h = HistoryBuilder::new();
    h.full(0, 0, &[]).zstd(true);
    for (i, blocks) in payloads.iter().enumerate() {
        h.delta((i as i64 + 1) * S, i as u64 + 1, blocks);
    }
    let cache = built(h.build(), &config(3600.0, u64::MAX));
    let bytes = std::fs::read(voxel_dir(cache.dir.path(), ENTRY).join("deltas.bin")).unwrap();
    let mut rest = bytes.as_slice();
    for (i, blocks) in payloads.iter().enumerate() {
        let (t_ns, tail) = rest.split_at(8);
        let (n, tail) = tail.split_at(4);
        let n = u32::from_le_bytes(n.try_into().unwrap()) as usize;
        assert_eq!(
            i64::from_le_bytes(t_ns.try_into().unwrap()),
            (i as i64 + 1) * S
        );
        assert_eq!(n, blocks.len());
        let (payload, tail) = tail.split_at(n * 16);
        assert_eq!(payload, delta_payload(blocks));
        rest = tail;
    }
    assert!(rest.is_empty());
}

#[test]
fn cache_layout_matches_architecture() {
    let cache = built(steady(3), &config(3600.0, u64::MAX));
    let dir = cache.dir.path().join("voxels").join(ENTRY);
    assert_eq!(voxel_dir(cache.dir.path(), ENTRY), dir);
    for path in [
        "index.parquet",
        "keyframes/0.bin.zst",
        "deltas.bin",
        "validity.json",
    ] {
        assert!(dir.join(path).is_file(), "{path}");
    }
    let reader =
        ParquetRecordBatchReaderBuilder::try_new(File::open(dir.join("index.parquet")).unwrap())
            .unwrap();
    let columns: Vec<(&str, DataType)> = reader
        .schema()
        .fields()
        .iter()
        .map(|f| (f.name().as_str(), f.data_type().clone()))
        .collect();
    assert_eq!(
        columns,
        [
            ("lod", DataType::UInt8),
            ("t_ns", DataType::Int64),
            ("sequence", DataType::UInt64),
            ("session", DataType::UInt64),
            ("kind", DataType::Utf8),
            ("offset", DataType::UInt64),
            ("len", DataType::UInt64),
            ("blocks", DataType::UInt32),
            ("segment", DataType::UInt32),
        ]
    );
}
