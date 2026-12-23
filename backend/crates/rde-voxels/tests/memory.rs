//! Peak memory of a build of a map that grows by DELTAs, printed for docs/cache.md.

use rde_voxels::testing::{Block, delta_payload, full_payload};
use rde_voxels::{UpdateKind, VoxelConfig, VoxelError, VoxelUpdate, build};

/// Blocks of one DELTA, one DELTA per second.
const PER_DELTA: u32 = 50_000;

/// A field of `/proc/self/status` in KiB.
fn status_kib(name: &str) -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .unwrap()
        .lines()
        .find_map(|l| l.strip_prefix(name))
        .and_then(|v| v.trim().strip_suffix(" kB"))
        .and_then(|v| v.parse().ok())
        .unwrap()
}

/// An empty FULL, then `blocks` new blocks in a flat sheet; with `passes` 2 every block gets a
/// second voxel later, so no block has one first seen time.
fn history(blocks: u32, passes: u32) -> impl Iterator<Item = Result<VoxelUpdate, VoxelError>> {
    let deltas = blocks / PER_DELTA;
    (0..=deltas * passes).map(move |n| {
        let (kind, payload) = if n == 0 {
            (UpdateKind::Full, full_payload(&[]))
        } else {
            let (pass, step) = ((n - 1) / deltas, (n - 1) % deltas);
            let added: Vec<Block> = (step * PER_DELTA..(step + 1) * PER_DELTA)
                .map(|i| {
                    let (x, y) = ((i % 2000) as i32, (i / 2000) as i32);
                    (4 * x, 0, 2 * y, (2 << pass) - 1)
                })
                .collect();
            (UpdateKind::Delta, delta_payload(&added))
        };
        Ok(VoxelUpdate {
            t_ns: i64::from(n) * 1_000_000_000,
            session: 1,
            sequence: u64::from(n),
            kind,
            compression: 0,
            resolution: 0.02,
            data: payload,
        })
    })
}

#[test]
#[ignore = "millions of blocks; run with -- --ignored --nocapture"]
fn peak_memory_of_a_map_grown_by_deltas() {
    for passes in [1, 2] {
        for blocks in [2_000_000, 4_000_000] {
            let dir = tempfile::tempdir().unwrap();
            // VmHWM starts again from the memory in use now.
            std::fs::write("/proc/self/clear_refs", "5").unwrap();
            let before = status_kib("VmRSS:");
            let report = build(
                history(blocks, passes),
                dir.path(),
                "v",
                &VoxelConfig::default(),
            )
            .unwrap();
            let growth = (status_kib("VmHWM:") - before) / 1024;
            assert_eq!(report.final_blocks, u64::from(blocks));
            println!("passes {passes}, {blocks} blocks: peak growth {growth} MiB");
        }
    }
}
