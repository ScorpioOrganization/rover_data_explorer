//! `header_only`: every file holds only its header, as right after a start (the local session 3
//! has v2 or v3 headers with type names and no records).

use crate::entries::{Clock, EntryPlan, Rnd, build_entry, session_zero};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::FormatVersion;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("header_only");
    let clock = Clock::random(&mut rnd);
    let mut session = Session::dir(&session_zero(style));
    // (entry, type, format version of the header, zstd level, last message only)
    let entries = [
        (
            "birds_eye_enabled",
            "std_msgs/Bool",
            FormatVersion::V1,
            0,
            false,
        ),
        (
            "robot_pose",
            "geometry_msgs/PoseStamped",
            FormatVersion::V1,
            0,
            false,
        ),
        (
            "errors_counter",
            "std_msgs/UInt16",
            FormatVersion::V1,
            0,
            false,
        ),
        (
            "joint_states",
            "sensor_msgs/JointState",
            FormatVersion::V2,
            0,
            false,
        ),
        (
            "autonomy_manager_state",
            "scorpio_interfaces/AutonomyManagerState",
            FormatVersion::V2,
            0,
            false,
        ),
        (
            "machine_resources",
            "scorpio_interfaces/MachineResources",
            FormatVersion::V3,
            0,
            false,
        ),
        (
            "current_instruction_list",
            "scorpio_interfaces/AutonomyManagerInstructionList",
            FormatVersion::V3,
            0,
            false,
        ),
        // compressed and last message only, as `fused_pointcloud` is configured
        (
            "fused_pointcloud",
            "sensor_msgs/msg/PointCloud2",
            FormatVersion::V3,
            3,
            true,
        ),
    ];
    for (name, full_type, version, level, last_only) in entries {
        let mut plan = EntryPlan::new(name, version, full_type, clock.start_ns);
        if level > 0 {
            plan = plan.zstd(level);
        }
        plan.last_only = last_only;
        session.add_entry(name, build_entry(&plan));
    }
    let mut out = Case::new("header_only");
    out.sessions.push(session);
    out
}
