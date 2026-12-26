//! Latency of the reader on the cache of the synthetic 5 h history (docs/measurements.md, "3D
//! scene, 5 h synthetic"). Ignored: it needs that cache, see the section for how to make it.
//! `RDE_BENCH_VOXELS` is that cache dir, default `.rde_cache/bench-voxels` of the repository.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Instant;

use rde_voxels::{CropBox, CropMode, StateQuery, VoxelReader};

const ENTRY: &str = "r3v_voxels_recording";
const TIMES: usize = 50;
const CROP_EDGE_M: f64 = 12.0;
const NS_PER_S: i64 = 1_000_000_000;

/// As in the 3D scene (`timeBuckets`, `timeBucketRequests` of frontend/src/scene3d/config.ts).
const TIME_BUCKETS: usize = 32;
const TIME_BUCKET_REQUESTS: usize = 2;

/// The tests would slow each other down.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn open() -> VoxelReader {
    let cache = std::env::var_os("RDE_BENCH_VOXELS")
        .map_or_else(
            || PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../.rde_cache/bench-voxels"),
            PathBuf::from,
        )
        .join("sessions");
    let sessions: Vec<PathBuf> = std::fs::read_dir(&cache)
        .unwrap_or_else(|e| panic!("{}: {e}", cache.display()))
        .filter_map(|e| {
            let dir = e.unwrap().path();
            dir.join("voxels").join(ENTRY).is_dir().then_some(dir)
        })
        .collect();
    assert_eq!(sessions.len(), 1, "one session in {}", cache.display());
    VoxelReader::open(&sessions[0], ENTRY).unwrap()
}

/// [`TIMES`] seeded times inside the valid history.
fn times(reader: &VoxelReader) -> Vec<i64> {
    let valid = reader
        .validity()
        .iter()
        .find(|v| v.valid)
        .expect("a valid interval");
    let mut seed = 0x35_68u64;
    (0..TIMES)
        .map(|_| {
            // splitmix64
            seed = seed.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut x = seed;
            x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            x ^= x >> 31;
            valid.t0_ns + (x % (valid.t1_ns - valid.t0_ns) as u64) as i64
        })
        .collect()
}

/// Where the robot scanned just before `t_ns`, meters in the r3v world.
fn scanned_at(reader: &VoxelReader, t_ns: i64) -> [f64; 3] {
    let chunk = reader
        .deltas(t_ns - 3 * NS_PER_S, t_ns, 0, usize::MAX)
        .unwrap();
    // records of `i64 t_ns, u32 n, n * 16` bytes
    let mut rest = chunk.bytes.as_slice();
    let mut origin = None;
    while rest.len() >= 12 {
        let blocks = u32::from_le_bytes(rest[8..12].try_into().unwrap()) as usize;
        if blocks > 0 && blocks != u32::MAX as usize {
            let at =
                |i: usize| i32::from_le_bytes(rest[12 + 4 * i..16 + 4 * i].try_into().unwrap());
            origin = Some([at(0), at(1), at(2)]);
            rest = &rest[12 + 16 * blocks..];
        } else {
            rest = &rest[12..];
        }
    }
    origin
        .map(|o| o.map(|v| f64::from(v) * 0.02))
        .unwrap_or_else(|| {
            let e = reader.info().extent;
            std::array::from_fn(|a| (e.min[a] + e.max[a]) / 2.0)
        })
}

fn load() -> String {
    std::fs::read_to_string("/proc/loadavg")
        .unwrap_or_default()
        .split_whitespace()
        .take(3)
        .collect::<Vec<_>>()
        .join(" ")
}

/// Asks for every query, prints a JSON line and returns the 95th percentile in ms.
fn measure(name: &str, reader: &VoxelReader, queries: Vec<StateQuery>) -> f64 {
    measure_each(name, &queries, |query| {
        reader.state_at(query).unwrap().voxels
    })
}

/// [`measure`] of any `work`, which returns its number of voxels.
fn measure_each<T>(name: &str, items: &[T], work: impl Fn(&T) -> u64) -> f64 {
    let before = load();
    let mut ms = Vec::new();
    let mut voxels = Vec::new();
    for item in items {
        let start = Instant::now();
        voxels.push(work(item));
        ms.push(start.elapsed().as_secs_f64() * 1e3);
    }
    ms.sort_by(f64::total_cmp);
    voxels.sort_unstable();
    // nearest rank
    let rank = |p: usize| ms[(ms.len() * p).div_ceil(100) - 1];
    let p95 = rank(95);
    println!(
        "{{\"test\":\"{name}\",\"n\":{},\"p50_ms\":{:.0},\"p95_ms\":{p95:.0},\"max_ms\":{:.0},\
         \"voxels_median\":{},\"voxels_max\":{},\"load\":\"{before} -> {}\"}}",
        ms.len(),
        rank(50),
        rank(100),
        voxels[voxels.len() / 2],
        voxels[voxels.len() - 1],
        load(),
    );
    p95
}

#[test]
#[ignore = "needs the cache of the 5 h history; run with --release -- --ignored --nocapture"]
fn state_lod2_p95_under_300_ms() {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let reader = open();
    let queries = times(&reader)
        .into_iter()
        .map(|t_ns| StateQuery {
            t_ns,
            lod: 2,
            crop: None,
            seen: None,
        })
        .collect();
    let p95 = measure("state_lod2", &reader, queries);
    assert!(p95 < 300.0, "p95 {p95:.0} ms");
}

#[test]
#[ignore = "needs the cache of the 5 h history; run with --release -- --ignored --nocapture"]
fn state_crop_lod0_p95_under_500_ms() {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let reader = open();
    let queries = times(&reader)
        .into_iter()
        .map(|t_ns| {
            let at = scanned_at(&reader, t_ns);
            let half = CROP_EDGE_M / 2.0;
            StateQuery {
                t_ns,
                lod: 0,
                crop: Some((
                    CropBox {
                        min: at.map(|c| c - half),
                        max: at.map(|c| c + half),
                    },
                    CropMode::Inside,
                )),
                seen: None,
            }
        })
        .collect();
    let p95 = measure("state_crop_lod0", &reader, queries);
    assert!(p95 < 500.0, "p95 {p95:.0} ms");
}

/// The answer to a click on the map. Printed only: there is no target.
#[test]
#[ignore = "needs the cache of the 5 h history; run with --release -- --ignored --nocapture"]
fn probe_of_one_voxel() {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let reader = open();
    let places: Vec<(i64, [f64; 3])> = times(&reader)
        .into_iter()
        .map(|t_ns| (t_ns, scanned_at(&reader, t_ns)))
        .collect();
    measure_each("probe", &places, |&(t_ns, at)| {
        u64::from(reader.probe(t_ns, at).unwrap().present)
    });
}

/// One picture of the colours by the time first seen: a map per stretch of the recording, of the
/// level the 3D scene takes for this map. Printed only: there is no target.
#[test]
#[ignore = "needs the cache of the 5 h history; run with --release -- --ignored --nocapture"]
fn time_mode_picture() {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let reader = open();
    let segment = reader.segments()[0].clone();
    let second = |t_ns: i64| ((t_ns - segment.t0_ns) / NS_PER_S) as usize;
    let seconds = second(segment.t1_ns) + 1;
    let edge = |i: usize| (i * seconds / TIME_BUCKETS) as u16;
    let some: Vec<i64> = times(&reader).into_iter().step_by(13).collect();
    measure_each("time_mode_picture", &some, |&t_ns| {
        let buckets: Vec<(u16, u16)> = (0..TIME_BUCKETS)
            .map(|i| (edge(i), edge(i + 1)))
            .filter(|&(from, _)| usize::from(from) <= second(t_ns))
            .collect();
        let next = AtomicUsize::new(0);
        let voxels = AtomicU64::new(0);
        std::thread::scope(|scope| {
            for _ in 0..TIME_BUCKET_REQUESTS {
                scope.spawn(|| {
                    while let Some(&seen) = buckets.get(next.fetch_add(1, Ordering::Relaxed)) {
                        let state = reader.state_at(&StateQuery {
                            t_ns,
                            lod: 1,
                            crop: None,
                            seen: Some(seen),
                        });
                        voxels.fetch_add(state.unwrap().voxels, Ordering::Relaxed);
                    }
                });
            }
        });
        voxels.into_inner()
    });
}
