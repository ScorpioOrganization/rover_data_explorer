//! Semantics of the five recorder entries added by M4.1: battery voltage, GNSS, odometry,
//! RouterBoard status and subsystems status.

use std::path::{Path, PathBuf};

use rde_schema::{
    ArrayKind, DerivedKind, FieldKind, FieldSemantics, PrimType, Registry, Role, Semantics,
};

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn registry() -> Registry {
    Registry::load(&repo().join("schemas/msgs")).unwrap()
}

fn sem() -> Semantics {
    Semantics::load(&repo().join("schemas/semantics")).unwrap()
}

const DEG_C: &str = "\u{00b0}C";

fn check_units(ty: &str, pairs: &[(&str, &str)]) {
    let s = sem();
    for (path, unit) in pairs {
        assert_eq!(
            s.field(Some(ty), path).unit.as_deref(),
            Some(*unit),
            "{ty} {path}"
        );
    }
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn registry_knows_the_new_types() {
    let r = registry();
    let f = |ty: &str, name: &str| {
        r.get(ty)
            .unwrap_or_else(|| panic!("{ty} missing"))
            .fields
            .iter()
            .find(|x| x.name == name)
            .unwrap_or_else(|| panic!("{ty}.{name} missing"))
            .clone()
    };
    for n in ["header", "child_frame_id", "pose", "twist"] {
        f("nav_msgs/Odometry", n);
    }
    for n in ["latitude", "longitude", "altitude"] {
        assert_eq!(
            f("sensor_msgs/NavSatFix", n).kind,
            FieldKind::Prim(PrimType::F64)
        );
    }
    assert_eq!(
        f("sensor_msgs/NavSatFix", "position_covariance").array,
        ArrayKind::Fixed(9)
    );
    assert_eq!(
        f("scorpio_interfaces/RouterboardStatus", "voltage_v").kind,
        FieldKind::Prim(PrimType::F32)
    );
    assert_eq!(
        f(
            "scorpio_interfaces/RouterboardStatus",
            "wifi_client_signal_dbm"
        )
        .array,
        ArrayKind::Unbounded
    );
    assert_eq!(
        f("scorpio_interfaces/SubsystemsStatus", "rover_voltage").kind,
        FieldKind::Prim(PrimType::F64)
    );
    assert_eq!(
        f("scorpio_interfaces/SubsystemsStatus", "gps_fix_is_ok").kind,
        FieldKind::Prim(PrimType::Bool)
    );
}

#[test]
fn battery_voltage_data_is_volts() {
    let s = sem();
    let b = s.entry_field("battery_voltage", Some("std_msgs/Float64"), "data");
    assert_eq!(b.unit.as_deref(), Some("V"));
    assert_eq!(b.label.as_deref(), Some("Battery voltage"));
    let c = s.entry_field("vesc1_input_voltage", Some("std_msgs/Float32"), "data");
    assert_eq!(c.unit.as_deref(), Some("V"));
    assert_ne!(c.label.as_deref(), Some("Battery voltage"));
    let d = s.entry_field("vesc1_input_voltage", Some("std_msgs/Float64"), "data");
    assert_ne!(d.label.as_deref(), Some("Battery voltage"));
}

#[test]
fn gnss_fix_units() {
    check_units(
        "sensor_msgs/NavSatFix",
        &[
            ("latitude", "\u{00b0}"),
            ("longitude", "\u{00b0}"),
            ("altitude", "m"),
            ("position_covariance", "m^2"),
        ],
    );
    let labels = registry()
        .enum_labels("sensor_msgs/NavSatStatus", "status")
        .unwrap();
    assert!(labels.contains(&(-1, "NO_FIX".to_string())));
    assert!(labels.contains(&(0, "FIX".to_string())));
}

#[test]
fn odometry_roles_and_units() {
    let s = sem();
    let ty = Some("nav_msgs/Odometry");
    for (p, role) in [
        ("pose.pose.position.x", Role::PositionX),
        ("pose.pose.position.y", Role::PositionY),
        ("pose.pose.position.z", Role::PositionZ),
        ("pose.pose.orientation", Role::Orientation),
    ] {
        assert_eq!(s.field(ty, p).role, Some(role), "{p}");
    }
    check_units(
        "nav_msgs/Odometry",
        &[
            ("twist.twist.linear.x", "m/s"),
            ("twist.twist.angular.z", "rad/s"),
        ],
    );
    let d = s.derived("nav_msgs/Odometry");
    for (name, kind) in [
        ("yaw", DerivedKind::YawFromQuaternion),
        ("pitch", DerivedKind::PitchFromQuaternion),
        ("roll", DerivedKind::RollFromQuaternion),
    ] {
        let x = d
            .iter()
            .find(|x| x.name == name)
            .unwrap_or_else(|| panic!("{name}"));
        assert_eq!(x.kind, kind);
        assert_eq!(x.from, ["pose.pose.orientation"]);
        assert_eq!(x.unit.as_deref(), Some("rad"));
    }
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn routerboard_status_units() {
    check_units(
        "scorpio_interfaces/RouterboardStatus",
        &[
            ("voltage_v", "V"),
            ("temperature_c", DEG_C),
            ("cpu_temperature_c", DEG_C),
            ("cpu_load_pct", "%"),
            ("uptime_s", "s"),
            ("free_memory_bytes", "B"),
            ("wifi_frequency_mhz", "MHz"),
            ("wifi_noise_floor_dbm", "dBm"),
            ("wifi_client_signal_dbm", "dBm"),
            ("wifi_client_snr_db", "dB"),
            ("wifi_client_tx_rate_mbps", "Mbit/s"),
            ("wifi_client_tx_throughput_bps", "bit/s"),
        ],
    );
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn subsystems_status_units_and_states() {
    let ty = "scorpio_interfaces/SubsystemsStatus";
    check_units(
        ty,
        &[
            ("rover_voltage", "V"),
            ("drive_wheel_1_temperature", DEG_C),
            ("rover_to_base_ping", "ms"),
            ("mani_base_joint_time_since_last_position", "s"),
            ("oak_framerate", "fps"),
        ],
    );
    let s = sem();
    for p in ["routerboard_monitor_is_working", "gps_fix_is_ok"] {
        assert_eq!(s.field(Some(ty), p).role, Some(Role::State), "{p}");
    }
}

#[test]
fn semantics_of_empty_entries_is_harmless() {
    let s = sem();
    for (e, t) in [
        ("gnss_fix", "sensor_msgs/NavSatFix"),
        ("odometry_filtered", "nav_msgs/Odometry"),
        ("routerboard_status", "scorpio_interfaces/RouterboardStatus"),
        ("subsystems_status", "scorpio_interfaces/SubsystemsStatus"),
        ("never_recorded", "std_msgs/Float64"),
    ] {
        assert_eq!(
            s.entry_field(e, Some(t), "nothing.here"),
            FieldSemantics::default(),
            "{e}"
        );
        assert_eq!(
            s.entry_field(e, None, "data"),
            FieldSemantics::default(),
            "{e}"
        );
    }
}
