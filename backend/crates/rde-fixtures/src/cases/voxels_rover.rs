//! `voxels_rover`: a voxel map together with poses of the rover, for the colours that start at the
//! height of the rover. Session `00000000000000000044_2026-11-29_10_00_00`: a FULL at 1 s and 20
//! DELTAs one second apart, and `robot_pose` once a second at (2, 2, 0.5).

use crate::entries::{Clock, EntryPlan, Rnd, build_entry, point};
use crate::expected::Case;
use crate::names::NameStyle;
use crate::val::FormatVersion;
use crate::voxel_payload::{DELTA, FULL, Message, full_payload, random_delta, recording};

use super::rover_scene::pose_stamped;

const SESSION: u64 = 3_456_789_012_345_678;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("voxels_rover");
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
    let records = (1..22)
        .map(|s| {
            let t = clock.at_s(f64::from(s));
            (t, pose_stamped(t, point(2.0, 2.0, 0.5)))
        })
        .collect();
    let start = clock.start_ns;
    let pose = EntryPlan::new(
        "robot_pose",
        FormatVersion::V3,
        "geometry_msgs/PoseStamped",
        start,
    )
    .shuffled_records(&mut rnd, records);
    let mut case = recording("voxels_rover", 44, style, &mut rnd, clock, messages);
    case.sessions[0].add_entry(&pose.name, build_entry(&pose));
    case
}
