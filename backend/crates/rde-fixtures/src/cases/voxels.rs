//! `voxels`: the recording stream of the voxel map (`r3v_interfaces/VoxelMapUpdate`, docs/data-
//! formats.md "Voxel stream") in `voxels_recording.yaml.zst`, v3, zstd level 3, with every
//! history break a replayer must notice. Payloads are small maps of a few groups.

use sha2::{Digest, Sha256};

use crate::entries::{Clock, EntryPlan, Rnd, build_entry, session_zero, voxel_update};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::FormatVersion;
use crate::voxel_payload::{DELTA, FULL, NONE, ZSTD, delta_payload, full_payload};
use crate::zst::zstd_standalone_frame;

/// A random id per voxelizer start, below 2^53.
const SESSION_A: u64 = 1_234_567_890_123_456;
const SESSION_B: u64 = 7_654_321_098_765_432;

/// One record to write: session id, sequence, kind, compression, payload (before compression).
struct Step {
    session: u64,
    sequence: u64,
    kind: u64,
    compression: u64,
    payload: Vec<u8>,
}

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("voxels");
    let clock = Clock::random(&mut rnd);
    let delta = |rnd: &mut Rnd, count: usize| {
        let blocks: Vec<(i32, i32, i32, u32)> = (0..count)
            .map(|_| {
                (
                    4 * rnd.range(-8, 8) as i32,
                    4 * rnd.range(-8, 8) as i32,
                    2 * rnd.range(0, 4) as i32,
                    rnd.u64() as u32 | 1,
                )
            })
            .collect();
        delta_payload(&blocks)
    };
    let step = |session, sequence, kind, compression, payload| Step {
        session,
        sequence,
        kind,
        compression,
        payload,
    };
    let steps = vec![
        // a DELTA before the first FULL of the session cannot be applied
        step(SESSION_A, 41, DELTA, NONE, delta(&mut rnd, 3)),
        step(
            SESSION_A,
            42,
            FULL,
            ZSTD,
            full_payload(&[(0, 0, 0), (1, 0, 0)], &mut rnd),
        ),
        step(SESSION_A, 43, DELTA, NONE, delta(&mut rnd, 4)),
        step(SESSION_A, 44, DELTA, ZSTD, delta(&mut rnd, 6)),
        // an empty DELTA is a heartbeat
        step(SESSION_A, 45, DELTA, NONE, Vec::new()),
        // 46 is missing: the history is broken until the next FULL
        step(SESSION_A, 47, DELTA, NONE, delta(&mut rnd, 2)),
        // the voxelizer restarted: a new session
        step(SESSION_B, 1, DELTA, NONE, delta(&mut rnd, 3)),
        step(
            SESSION_B,
            2,
            FULL,
            NONE,
            full_payload(&[(0, 0, 0)], &mut rnd),
        ),
        step(SESSION_B, 3, DELTA, ZSTD, delta(&mut rnd, 2)),
        step(
            SESSION_B,
            4,
            FULL,
            NONE,
            full_payload(&[(0, 0, 0), (0, 1, 0)], &mut rnd),
        ),
        // an empty FULL clears the map
        step(SESSION_B, 5, FULL, NONE, Vec::new()),
    ];

    let mut hashes = Vec::new();
    let mut records = Vec::new();
    for (k, s) in steps.iter().enumerate() {
        let data = if s.compression == ZSTD {
            zstd_standalone_frame(&s.payload, 3)
        } else {
            s.payload.clone()
        };
        hashes.push(hex::encode(Sha256::digest(&data)));
        let t = clock.at_s(1.0 + k as f64);
        records.push((
            t,
            voxel_update(
                t - 30_000_000,
                s.session,
                s.sequence,
                s.kind,
                s.compression,
                &data,
            ),
        ));
    }
    let plan = EntryPlan::new(
        "voxels_recording",
        FormatVersion::V3,
        "r3v_interfaces/VoxelMapUpdate",
        clock.start_ns,
    )
    .zstd(3)
    .shuffled_records(&mut rnd, records);
    let mut built = build_entry(&plan);
    built.expected.payload_sha256 = Some(hashes);

    let mut session = Session::dir(&session_zero(style));
    session.add_entry("voxels_recording", built);
    let mut case = Case::new("voxels");
    case.sessions.push(session);
    case
}
