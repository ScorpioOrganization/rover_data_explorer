//! `rover_scene`: one plain v3 session with the data of the 3D scene: poses, joints, one goal and
//! one planned path (M6.7). Session `00000000000000000043_2026-11-29_10_00_00`.
//!
//! Every time is seconds after the session start and every header stamp equals the receive time:
//!
//! | Entry | Records |
//! |---|---|
//! | `robot_pose` | (1, 2, 0.5) at 1 s, (2, 2, 0.5) at 2 s, (3, 2, 0.5) at 3 s, identity orientation |
//! | `joint_states` | `shoulder` 0.5 and `elbow` -0.25 at 1 s |
//! | `path_planner_set_goal` | (4, 2, 0.5) with a yaw of 90 degrees at 2 s |
//! | `path_planner_path` | (1, 2, 0), (2, 2.5, 0), (3, 3, 0.25) at 2 s, frame `map` |

use crate::entries::{
    Clock, EntryPlan, Rnd, build_entry, float, header_val, local_start, msg, point, text,
    yaw_quaternion,
};
use crate::expected::{Case, Session};
use crate::names::{NameStyle, session_name};
use crate::val::{FormatVersion, Val};

const CASE: &str = "rover_scene";
/// The 20 digit index of the session name.
const SESSION_INDEX: u64 = 43;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case(CASE);
    let clock = Clock::random(&mut rnd);
    let mut session = Session::dir(&session_name(SESSION_INDEX, local_start(), style));
    let start = clock.start_ns;
    let plan =
        |name: &str, full_type: &str| EntryPlan::new(name, FormatVersion::V3, full_type, start);

    let records = [1.0, 2.0, 3.0]
        .into_iter()
        .map(|s| {
            let t = clock.at_s(s);
            (t, pose_stamped(t, point(s, 2.0, 0.5)))
        })
        .collect();
    let pose = plan("robot_pose", "geometry_msgs/PoseStamped").shuffled_records(&mut rnd, records);

    let t = clock.at_s(1.0);
    let joints = msg([
        ("header", header_val(t, "")),
        ("name", Val::Array(vec![text("shoulder"), text("elbow")])),
        ("position", Val::PrimArray(vec![float(0.5), float(-0.25)])),
        ("velocity", Val::PrimArray(vec![float(0.0), float(0.0)])),
        ("effort", Val::PrimArray(vec![float(0.0), float(0.0)])),
    ]);
    let joints = plan("joint_states", "sensor_msgs/JointState")
        .shuffled_records(&mut rnd, vec![(t, joints)]);

    let goal = msg([
        ("position", point(4.0, 2.0, 0.5)),
        (
            "orientation",
            yaw_quaternion(std::f64::consts::FRAC_PI_2, 0.0),
        ),
    ]);
    let goal = plan("path_planner_set_goal", "geometry_msgs/Pose")
        .shuffled_records(&mut rnd, vec![(clock.at_s(2.0), goal)]);

    let t = clock.at_s(2.0);
    let poses = [(1.0, 2.0, 0.0), (2.0, 2.5, 0.0), (3.0, 3.0, 0.25)]
        .into_iter()
        .map(|(x, y, z)| pose_stamped(t, point(x, y, z)))
        .collect();
    let path = msg([
        ("header", header_val(t, "map")),
        ("poses", Val::Array(poses)),
    ]);
    let path =
        plan("path_planner_path", "nav_msgs/Path").shuffled_records(&mut rnd, vec![(t, path)]);

    for entry in [&pose, &joints, &goal, &path] {
        session.add_entry(&entry.name, build_entry(entry));
    }
    let mut case = Case::new(CASE);
    case.sessions.push(session);
    case
}

/// `geometry_msgs/PoseStamped` in frame `map` with identity orientation, stamped with the receive
/// time.
pub(super) fn pose_stamped(recv_ns: i64, position: Val) -> Val {
    msg([
        ("header", header_val(recv_ns, "map")),
        (
            "pose",
            msg([
                ("position", position),
                ("orientation", yaw_quaternion(0.0, 0.0)),
            ]),
        ),
    ])
}
