//! Payloads of the voxel stream (docs/data-formats.md, "Voxel stream") and the recording of the
//! cases that replay them.

use sha2::{Digest, Sha256};

use crate::entries::{Clock, EntryPlan, Rnd, build_entry, local_start, voxel_update_at};
use crate::expected::{Case, Session};
use crate::names::{NameStyle, session_name};
use crate::val::FormatVersion;
use crate::zst::zstd_standalone_frame;

/// `kind` values of the message.
pub(crate) const DELTA: u64 = 0;
pub(crate) const FULL: u64 = 1;
/// `compression` values of the message.
pub(crate) const NONE: u64 = 0;
pub(crate) const ZSTD: u64 = 1;
/// The entry of the recorded voxel map (M4.12).
const ENTRY: &str = "r3v_voxels_recording";

/// One DELTA block: origin (x and y multiples of 4, z of 2) and the voxel mask.
pub(crate) fn delta_payload(blocks: &[(i32, i32, i32, u32)]) -> Vec<u8> {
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
pub(crate) fn morton(bx: usize, by: usize, bz: usize) -> usize {
    (0..4).fold(0, |m, i| {
        m | ((bx >> i) & 1) << (3 * i)
            | ((by >> i) & 1) << (3 * i + 1)
            | ((bz >> i) & 1) << (3 * i + 2)
    })
}

/// FULL payload of the groups with the given keys (coordinates shifted right by 6): a floor one
/// voxel thick in the lowest block layer and a few obstacles above it.
pub(crate) fn full_payload(keys: &[(i32, i32, i32)], rnd: &mut Rnd) -> Vec<u8> {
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

/// One message of [`recording`].
pub(crate) struct Message {
    /// Receive time in seconds after the session start.
    pub at_s: u32,
    pub session: u64,
    pub sequence: u64,
    pub kind: u64,
    pub resolution: f64,
    /// Uncompressed; a FULL is recorded zstd compressed, a DELTA as it is.
    pub payload: Vec<u8>,
}

/// A DELTA of `count` random blocks around the origin.
pub(crate) fn random_delta(rnd: &mut Rnd, count: usize) -> Vec<u8> {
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
}

/// The case `name`: one session number `number` with the entry `r3v_voxels_recording` (v3, zstd
/// level 3) holding `messages`.
pub(crate) fn recording(
    name: &str,
    number: u64,
    style: NameStyle,
    rnd: &mut Rnd,
    clock: Clock,
    messages: Vec<Message>,
) -> Case {
    let mut hashes = Vec::new();
    let mut records = Vec::new();
    for m in messages {
        let (compression, data) = if m.kind == FULL {
            (ZSTD, zstd_standalone_frame(&m.payload, 3))
        } else {
            (NONE, m.payload)
        };
        hashes.push(hex::encode(Sha256::digest(&data)));
        let t = clock.at_s(f64::from(m.at_s));
        records.push((
            t,
            voxel_update_at(
                t - 30_000_000,
                m.session,
                m.sequence,
                m.kind,
                compression,
                m.resolution,
                &data,
            ),
        ));
    }
    let plan = EntryPlan::new(
        ENTRY,
        FormatVersion::V3,
        "r3v_interfaces/VoxelMapUpdate",
        clock.start_ns,
    )
    .zstd(3)
    .shuffled_records(rnd, records);
    let mut built = build_entry(&plan);
    built.expected.payload_sha256 = Some(hashes);

    let mut session = Session::dir(&session_name(number, local_start(), style));
    session.add_entry(ENTRY, built);
    let mut case = Case::new(name);
    case.sessions.push(session);
    case
}
