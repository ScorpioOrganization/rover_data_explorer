//! `voxels_gap`: every way a history with a FULL breaks and comes back: a FULL and DELTAs, a
//! sequence gap, a FULL, a new voxelizer session, a FULL, then a FULL with a new resolution.

use crate::entries::{Clock, Rnd};
use crate::expected::Case;
use crate::names::NameStyle;
use crate::voxel_payload::{DELTA, FULL, Message, full_payload, random_delta, recording};

const SESSION_A: u64 = 3_456_789_012_345_678;
const SESSION_B: u64 = 4_567_890_123_456_789;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("voxels_gap");
    let clock = Clock::random(&mut rnd);
    // (receive second, session, sequence, kind, resolution)
    let steps = [
        (1, SESSION_A, 1, FULL, 0.02),
        (2, SESSION_A, 2, DELTA, 0.02),
        (3, SESSION_A, 3, DELTA, 0.02),
        // 4 is missing
        (4, SESSION_A, 5, DELTA, 0.02),
        (5, SESSION_A, 6, DELTA, 0.02),
        (6, SESSION_A, 7, FULL, 0.02),
        (7, SESSION_A, 8, DELTA, 0.02),
        (8, SESSION_B, 1, DELTA, 0.02),
        (9, SESSION_B, 2, FULL, 0.02),
        (10, SESSION_B, 3, DELTA, 0.02),
        (11, SESSION_B, 4, FULL, 0.08),
        (12, SESSION_B, 5, DELTA, 0.08),
    ];
    let messages = steps
        .into_iter()
        .map(|(at_s, session, sequence, kind, resolution)| Message {
            at_s,
            session,
            sequence,
            kind,
            resolution,
            payload: if kind == FULL {
                full_payload(&[(0, 0, 0)], &mut rnd)
            } else {
                random_delta(&mut rnd, 3)
            },
        })
        .collect();
    recording("voxels_gap", 41, style, &mut rnd, clock, messages)
}
