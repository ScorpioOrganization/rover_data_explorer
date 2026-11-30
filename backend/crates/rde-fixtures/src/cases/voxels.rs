//! `voxels`: the recording stream of the voxel map (`r3v_interfaces/VoxelMapUpdate`, docs/data-
//! formats.md "Voxel stream") in `voxels_recording.yaml.zst`, v3, zstd level 3, with every
//! history break a replayer must notice. Payloads are small maps of a few groups.

use sha2::{Digest, Sha256};

use crate::entries::{Clock, EntryPlan, Rnd, build_entry, session_zero, voxel_update};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::FormatVersion;
use crate::zst::zstd_standalone_frame;

/// `kind` values of the message.
const DELTA: u64 = 0;
const FULL: u64 = 1;
/// `compression` values of the message.
const NONE: u64 = 0;
const ZSTD: u64 = 1;
/// A random id per voxelizer start, below 2^53.
const SESSION_A: u64 = 1_234_567_890_123_456;
const SESSION_B: u64 = 7_654_321_098_765_432;

/// One DELTA block: origin (x and y multiples of 4, z of 2) and the voxel mask.
fn delta_payload(blocks: &[(i32, i32, i32, u32)]) -> Vec<u8> {
    let mut out = Vec::with_capacity(blocks.len() * 16);
    for &(x, y, z, mask) in blocks {
        assert!(x % 4 == 0 && y % 4 == 0 && z % 2 == 0);
        for v in [x, y, z] {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out.extend_from_slice(&mask.to_le_bytes());
    }
    out
}

/// Position of a 4x4x4 block inside a 64x64x64 group: Morton order, x in the lowest bit.
fn morton(bx: usize, by: usize, bz: usize) -> usize {
    (0..4).fold(0, |m, i| {
        m | ((bx >> i) & 1) << (3 * i)
            | ((by >> i) & 1) << (3 * i + 1)
            | ((bz >> i) & 1) << (3 * i + 2)
    })
}

/// FULL payload of the groups with the given keys (coordinates shifted right by 6): a floor one
/// voxel thick in the lowest block layer and a few obstacles above it.
fn full_payload(keys: &[(i32, i32, i32)], rnd: &mut Rnd) -> Vec<u8> {
    let mut out = Vec::with_capacity(keys.len() * 32_784);
    for &(x, y, z) in keys {
        for v in [x, y, z] {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out.extend_from_slice(&0u32.to_le_bytes());
        let mut words = vec![0u64; 4096];
        // bits `lx | ly << 2 | lz << 4`: the plane lz = 0 is the low 16 bits
        for bx in 0..16 {
            for by in 0..16 {
                words[morton(bx, by, 0)] = 0xFFFF;
            }
        }
        for _ in 0..24 {
            let (bx, by) = (rnd.range(0, 16) as usize, rnd.range(0, 16) as usize);
            words[morton(bx, by, 1)] = 0x0001_0001_0001_0001 << rnd.range(0, 4);
        }
        for word in words {
            out.extend_from_slice(&word.to_le_bytes());
        }
    }
    out
}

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
