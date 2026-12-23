//! `voxels_no_initial_full`: DELTAs for 10 seconds before the first FULL (a recorder that joins a
//! running stream and gets its FULL late).

use crate::entries::{Clock, Rnd};
use crate::expected::Case;
use crate::names::NameStyle;
use crate::voxel_payload::{DELTA, FULL, Message, full_payload, random_delta, recording};

const SESSION: u64 = 5_678_901_234_567_890;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("voxels_no_initial_full");
    let clock = Clock::random(&mut rnd);
    let message = |at_s: u32, kind, payload| Message {
        at_s,
        session: SESSION,
        sequence: u64::from(at_s),
        kind,
        resolution: 0.02,
        payload,
    };
    let mut messages: Vec<Message> = (1..11)
        .map(|at_s| message(at_s, DELTA, random_delta(&mut rnd, 3)))
        .collect();
    messages.push(message(11, FULL, full_payload(&[(0, 0, 0)], &mut rnd)));
    messages.push(message(12, DELTA, random_delta(&mut rnd, 3)));
    recording(
        "voxels_no_initial_full",
        42,
        style,
        &mut rnd,
        clock,
        messages,
    )
}
