//! `voxels_basic`: a FULL, 20 DELTAs one second apart and a later FULL, one session, one
//! resolution.

use crate::entries::{Clock, Rnd};
use crate::expected::Case;
use crate::names::NameStyle;
use crate::voxel_payload::{DELTA, FULL, Message, full_payload, random_delta, recording};

const SESSION: u64 = 2_345_678_901_234_567;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("voxels_basic");
    let clock = Clock::random(&mut rnd);
    let message = |at_s: u32, kind, payload| Message {
        at_s,
        session: SESSION,
        sequence: u64::from(at_s),
        kind,
        resolution: 0.02,
        payload,
    };
    let mut messages = vec![message(
        1,
        FULL,
        full_payload(&[(0, 0, 0), (-1, 0, 0)], &mut rnd),
    )];
    for at_s in 2..22 {
        messages.push(message(at_s, DELTA, random_delta(&mut rnd, 5)));
    }
    messages.push(message(22, FULL, full_payload(&[(0, 0, 0)], &mut rnd)));
    recording("voxels_basic", 40, style, &mut rnd, clock, messages)
}
