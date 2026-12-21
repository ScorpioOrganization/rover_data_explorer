//! `rdm_v4_manifest`: a v4 session with its `manifest.yaml`, as a directory (S1) and as the archive
//! of the same files (S2), where the manifest is met between `joint_states` and `robot_pose`.

use crate::entries::{
    Built, Clock, EntryPlan, Rnd, build_entry, float, float32, local_start, msg, periodic_records,
    periodic_times, stamp_before, standard_entry, time_val, uint, utc_start_s,
};
use crate::expected::{Case, Session};
use crate::names::{NameStyle, session_name};
use crate::session::{ManifestEntrySpec, ManifestSpec, manifest_text};
use crate::val::{FormatVersion, Val};

/// Seconds every entry is recorded.
const DURATION_S: f64 = 20.0;

pub fn build(style: NameStyle) -> Case {
    let mtime = u64::try_from(utc_start_s()).expect("after 1970");
    let top = session_name(2, local_start(), style);
    let mut out = Case::new("rdm_v4_manifest");
    for mut session in [
        Session::dir(&session_name(1, local_start(), style)),
        Session::archive(&format!("{top}.tar.xz"), &top, mtime),
    ] {
        add_entries(&mut session);
        session.add_file("manifest.yaml", manifest_text(&manifest()).into_bytes());
        out.sessions.push(session);
    }
    out
}

/// The entries of the session, the same bytes at every call.
pub(super) fn add_entries(session: &mut Session) {
    let mut rnd = Rnd::for_case("rdm_v4_manifest");
    let clock = Clock::random(&mut rnd);
    for name in ["joint_states", "robot_pose"] {
        session.add_entry(
            name,
            standard_entry(name, FormatVersion::V4, &mut rnd, &clock, DURATION_S),
        );
    }
    session.add_entry("subsystems_status", subsystems_status(&mut rnd, &clock));
}

/// The manifest the recorder writes for these entries.
pub(super) fn manifest() -> ManifestSpec {
    let entry = |name: &str, topic: &str, full_type: &str| ManifestEntrySpec {
        name: name.to_string(),
        topic: topic.to_string(),
        full_type: full_type.to_string(),
        queue_size: 1,
        reliable: true,
        transient_local: false,
        filter_period_s: None,
        last_message_only: false,
        compress: 0,
        sync_request_topic: String::new(),
    };
    ManifestSpec {
        format_version: 4,
        recorder_revision: "8a12e26".to_string(),
        rover_hostname: "rover".to_string(),
        start_time_utc: "2026-11-29T09:00:00.000Z".to_string(),
        timezone: "Europe/Warsaw".to_string(),
        utc_offset_s: 3600,
        timer_period_s: 0.1,
        entries: vec![
            ManifestEntrySpec {
                filter_period_s: Some(0.5),
                ..entry(
                    "joint_states",
                    "/joint_states",
                    "sensor_msgs/msg/JointState",
                )
            },
            ManifestEntrySpec {
                reliable: false,
                filter_period_s: Some(1.0),
                ..entry("robot_pose", "/robot_pose", "geometry_msgs/msg/PoseStamped")
            },
            ManifestEntrySpec {
                filter_period_s: Some(2.0),
                compress: 3,
                ..entry(
                    "subsystems_status",
                    "/subsystems_status_collector/get_status",
                    "scorpio_interfaces/msg/SubsystemsStatus",
                )
            },
        ],
    }
}

/// `scorpio_interfaces/SubsystemsStatus` every 2 s, zstd compressed. Every field of the type is
/// there: ingest drops a last v4 record that lacks one.
fn subsystems_status(rnd: &mut Rnd, clock: &Clock) -> Built {
    let times = periodic_times(clock, 2.0, 2.0, DURATION_S);
    let records = periodic_records(rnd, &times, |r, t, k| {
        let mut fields: Vec<(String, Val)> = Vec::new();
        for name in FLAGS {
            fields.push((
                (*name).to_string(),
                Val::Bool(!name.starts_with("microscope")),
            ));
        }
        for name in COUNTS {
            fields.push(((*name).to_string(), uint(k + 15)));
        }
        for name in FLOATS {
            fields.push(((*name).to_string(), float32(r.float(0.0, 40.0))));
        }
        fields.push(("rover_voltage".to_string(), float(r.float(23.0, 29.0))));
        fields.push((
            "jetson_machine_resources_timestamp".to_string(),
            time_val(stamp_before(r, t)),
        ));
        let joints = (0..3)
            .map(|_| {
                msg([
                    ("effort", Val::Int(r.range(-50, 50))),
                    ("position", float32(r.float(-3.0, 3.0))),
                    ("velocity", float32(0.0)),
                ])
            })
            .collect();
        fields.push((
            "joints_states".to_string(),
            msg([("data", Val::Array(joints))]),
        ));
        fields.push((
            "network_hosts".to_string(),
            msg([
                ("address_first_octet", uint(10)),
                ("address_second_octet", uint(0)),
                ("address_third_octet", uint(0)),
                (
                    "hosts_last_octets",
                    Val::PrimArray([2, 3, 20].map(Val::UInt).to_vec()),
                ),
            ]),
        ));
        Val::Msg(fields)
    });
    let plan = EntryPlan::new(
        "subsystems_status",
        FormatVersion::V4,
        "scorpio_interfaces/SubsystemsStatus",
        clock.start_ns,
    )
    .zstd(3)
    .shuffled_records(rnd, records);
    build_entry(&plan)
}

/// The `bool` fields of `SubsystemsStatus`.
const FLAGS: &[&str] = &[
    "checkpoint_manager_is_available",
    "network_scanner_is_working",
    "obrotowa_movement_driver_is_working",
    "rosnode_status_list_is_working",
    "routerboard_monitor_is_working",
    "rosout_monitor_is_working",
    "rover_rpi_machine_resources_is_working",
    "rover_jetson_machine_resources_is_working",
    "zed_left_is_working",
    "zed_right_is_working",
    "oak_is_working",
    "realsense_is_working",
    "mast_left_front_is_working",
    "mast_left_rear_is_working",
    "mast_right_front_is_working",
    "mast_right_rear_is_working",
    "rover_visualization_is_working",
    "manicam_is_working",
    "birds_eye_is_working",
    "obrotowa_is_working",
    "image_detection_rect_is_working",
    "drillcam_is_working",
    "samplecam_is_working",
    "dualaxiscam_is_working",
    "mast_rear_is_working",
    "microscope_camera_is_working",
    "zed_left_is_enabled",
    "zed_right_is_enabled",
    "oak_is_enabled",
    "realsense_is_enabled",
    "mast_left_front_is_enabled",
    "mast_left_rear_is_enabled",
    "mast_right_front_is_enabled",
    "mast_right_rear_is_enabled",
    "rover_visualization_is_enabled",
    "manicam_is_enabled",
    "birds_eye_is_enabled",
    "obrotowa_is_enabled",
    "image_detection_rect_is_enabled",
    "drillcam_is_enabled",
    "samplecam_is_enabled",
    "dualaxiscam_is_enabled",
    "mast_rear_is_enabled",
    "robot_pose_is_ok",
    "gps_fix_is_ok",
    "rover_can_socket_is_ok",
    "manipulator_can_socket_is_ok",
    "path_follower_is_enabled",
    "robot_joint_state_publisher_manipulator_group_get_all_encoders_ok",
    "drive_driver_is_control_enabled",
    "drive_wheel_1_is_enabled",
    "drive_wheel_2_is_enabled",
    "drive_wheel_3_is_enabled",
    "drive_wheel_4_is_enabled",
    "can_board_manipulator_base_is_ok",
    "can_board_manipulator_shoulder_is_ok",
    "can_board_manipulator_elbow_is_ok",
    "can_board_manipulator_wrist_is_ok",
    "can_board_manipulator_basiacowa_is_ok",
    "can_board_manipulator_rotator_is_ok",
    "can_board_manipulator_gripper_is_ok",
    "can_board_signaller_is_ok",
    "can_board_drill_is_ok",
    "can_board_microscope_is_ok",
    "can_board_antenna_rotor_is_ok",
    "can_board_solenoid_is_ok",
    "can_board_dual_axis_camera_is_ok",
    "can_board_oak_vertical_is_ok",
    "can_board_ulep_is_ok",
    "vesc_drive_wheel_1_is_ok",
    "vesc_drive_wheel_2_is_ok",
    "vesc_drive_wheel_3_is_ok",
    "vesc_drive_wheel_4_is_ok",
];

/// Its unsigned integer fields.
const COUNTS: &[&str] = &[
    "zed_left_framerate",
    "zed_right_framerate",
    "oak_framerate",
    "realsense_framerate",
    "mast_left_front_framerate",
    "mast_left_rear_framerate",
    "mast_right_front_framerate",
    "mast_right_rear_framerate",
    "rover_visualization_framerate",
    "manicam_framerate",
    "birds_eye_framerate",
    "obrotowa_framerate",
    "image_detection_rect_framerate",
    "drillcam_framerate",
    "samplecam_framerate",
    "dualaxiscam_framerate",
    "mast_rear_framerate",
    "rover_can_driver_received_frames_per_second",
    "rover_can_driver_sent_frames_per_second",
    "manipulator_can_driver_received_frames_per_second",
    "manipulator_can_driver_sent_frames_per_second",
    "rosout_monitor_get_errors_counter",
    "rosout_monitor_get_warnings_counter",
    "rosout_monitor_get_errors_counter_last_second_delta",
    "rosout_monitor_get_warnings_counter_last_second_delta",
    "manipulator_can_boards_working_counter",
    "drive_vescs_working_counter",
    "rosbridge_bandwidth_tx",
    "rosbridge_bandwidth_rx",
    "jetson_ram_available",
    "jetson_disk_available_mb",
];

/// Its `float32` fields.
const FLOATS: &[&str] = &[
    "mani_base_joint_time_since_last_position",
    "shoulder_joint_time_since_last_position",
    "elbow_joint_time_since_last_position",
    "wrist1_joint_time_since_last_position",
    "basiakowa_joint_time_since_last_position",
    "wrist2_joint_time_since_last_position",
    "gripper_encoder_joint_time_since_last_position",
    "rover_to_base_ping",
    "base_to_rover_ping",
    "drive_wheel_1_temperature",
    "drive_wheel_2_temperature",
    "drive_wheel_3_temperature",
    "drive_wheel_4_temperature",
    "drive_wheel_1_total_current",
    "drive_wheel_2_total_current",
    "drive_wheel_3_total_current",
    "drive_wheel_4_total_current",
    "jetson_cpu_utilization",
    "jetson_cpu_temperature",
];
