// A session schema for the tests of the 2D views, shaped like the M1 cache writes it after M3.2:
// the topics of the fixture m3_pose_gap (a 180 s session) plus the `probe` topic of m3_bins, with
// roles and derived fields. Values follow the tables of the fixtures
// (backend/crates/rde-fixtures/src/cases/m3_pose_gap.rs, m3_bins.rs).
import type { ColumnType } from "../../model/generated/ColumnType";
import type { FieldInfo } from "../../model/generated/FieldInfo";
import type { SessionSchema } from "../../model/generated/SessionSchema";
import type { TimingClass } from "../../model/generated/TimingClass";
import type { TopicInfo } from "../../model/generated/TopicInfo";
import { AUTONOMY_STATE_LABELS, S0, at, fieldInfo } from "../../test/fixtures/schema";

const SESSION_S = 180;

function periodic(median: number): TopicInfo["timing"] {
  const cls: TimingClass = { type: "periodic", median_interval_s: median };
  return { class: cls, hold_s: 2.5 * median, decided_by: "data" };
}

// On change as M1.11 writes it: the hold is (session end - first sample) / 1e9.
function onChange(firstS: number): TopicInfo["timing"] {
  return { class: { type: "on_change" }, hold_s: SESSION_S - firstS, decided_by: "data" };
}

function topic(entry: string, extra: Partial<TopicInfo>): TopicInfo {
  return {
    entry,
    full_type: null,
    short_type: null,
    resolved_by: "manifest",
    format: "rdm-yaml-v3",
    count: 0,
    rate_hz: null,
    first_ns: null,
    last_ns: null,
    has_stamp: false,
    timing: onChange(0),
    fields: [],
    children: [],
    notes: [],
    ...extra,
  };
}

function field(ref: string, ty: ColumnType, extra: Partial<FieldInfo> = {}): FieldInfo {
  return fieldInfo(ref, ty, extra);
}

/** x, y, z of a position with the roles of the semantics, unit m. */
function position(prefix: string, axes: ("x" | "y" | "z")[] = ["x", "y", "z"]): FieldInfo[] {
  return axes.map((a) => field(`${prefix}.${a}`, "float", { unit: "m", role: `position_${a}` }));
}

/** The quaternion of an orientation, no role on the single components. */
function quaternion(prefix: string): FieldInfo[] {
  return ["x", "y", "z", "w"].map((a) => field(`${prefix}.${a}`, "float"));
}

/** yaw (and for a PoseStamped pitch and roll) derived from the orientation, unit rad. */
function attitude(prefix: string, names: string[]): FieldInfo[] {
  return names.map((n) =>
    field(`${prefix}.${n}`, "float", { unit: "rad", derived: true, min: -3.14, max: 3.14 }),
  );
}

export const TEST_SCHEMA: SessionSchema = {
  session_key: "00000000000000000030_2026-11-29_10_00_00-0123456789ab",
  start_ns: S0,
  end_ns: at(SESSION_S),
  topics: [
    // 1 Hz at 0..59 s and 120..179 s, a 60 s hole between; the hold is 2.5 s, so the hole is a gap
    topic("robot_pose", {
      full_type: "geometry_msgs/PoseStamped",
      short_type: "PoseStamped",
      count: 120,
      rate_hz: 1,
      first_ns: S0,
      last_ns: at(179),
      has_stamp: true,
      timing: periodic(1),
      fields: [
        ...position("robot_pose.pose.position").map((f) =>
          f.field.endsWith(".x") ? { ...f, min: 0, max: 1029.5 } : f,
        ),
        ...quaternion("robot_pose.pose.orientation"),
        ...attitude("robot_pose.pose.orientation", ["yaw", "pitch", "roll"]),
        field("robot_pose.pose.position.speed", "float", {
          unit: "m/s",
          derived: true,
          min: 0,
          max: 0.5,
          null_count: 1,
        }),
      ],
    }),
    // every 3 s from 0 to 177 s: signal -60, -75 from 60 s, -90 from 120 s; link down 150..165 s
    topic("routerboard_base_link_2_4ghz", {
      full_type: "scorpio_interfaces/RouterboardLink",
      short_type: "RouterboardLink",
      count: 60,
      rate_hz: 1 / 3,
      first_ns: S0,
      last_ns: at(177),
      has_stamp: true,
      timing: periodic(3),
      fields: [
        field("routerboard_base_link_2_4ghz.ip_address", "text"),
        field("routerboard_base_link_2_4ghz.router_connected", "bool"),
        field("routerboard_base_link_2_4ghz.link_up", "bool"),
        field("routerboard_base_link_2_4ghz.interface", "text"),
        field("routerboard_base_link_2_4ghz.mac_address", "text"),
        field("routerboard_base_link_2_4ghz.signal_dbm", "float", {
          unit: "dBm",
          min: -90,
          max: -60,
        }),
        field("routerboard_base_link_2_4ghz.tx_rate_mbps", "float", { unit: "Mbit/s" }),
        field("routerboard_base_link_2_4ghz.rx_rate_mbps", "float", { unit: "Mbit/s" }),
        field("routerboard_base_link_2_4ghz.tx_throughput_bps", "float", { unit: "bit/s" }),
        field("routerboard_base_link_2_4ghz.rx_throughput_bps", "float", { unit: "bit/s" }),
      ],
    }),
    // 1 Hz from 0 to 179 s: 5.0 before 60 s, then 50.0
    topic("ping_2_4_ghz", {
      full_type: "std_msgs/Float32",
      short_type: "Float32",
      count: 180,
      rate_hz: 1,
      first_ns: S0,
      last_ns: at(179),
      timing: periodic(1),
      fields: [field("ping_2_4_ghz.data", "float", { unit: "ms", min: 5, max: 50 })],
    }),
    // 2 Hz from 0 to 179.5 s: 10.0 before 90 s, then 20.0
    topic("vesc1_current", {
      full_type: "std_msgs/Float32",
      short_type: "Float32",
      count: 360,
      rate_hz: 2,
      first_ns: S0,
      last_ns: at(179.5),
      timing: periodic(0.5),
      fields: [field("vesc1_current.data", "float", { unit: "A", min: 10, max: 20 })],
    }),
    // states 0 at 0 s, 1 at 10 s, 5 at 50 s, 1 at 130 s, 4 at 170 s; the six labels of the
    // vendored msg, no FAIL and no code 6 (ruling R-M3-1)
    topic("autonomy_manager_state", {
      full_type: "scorpio_interfaces/AutonomyManagerState",
      short_type: "AutonomyManagerState",
      count: 5,
      first_ns: S0,
      last_ns: at(170),
      timing: onChange(0),
      fields: [
        field("autonomy_manager_state.state", "enum", {
          role: "state",
          enum_labels: AUTONOMY_STATE_LABELS,
          min: 0,
          max: 5,
        }),
      ],
    }),
    // 0 at 0 s, 2 at 55 s, 3 at 170 s
    topic("errors_counter", {
      full_type: "std_msgs/UInt16",
      short_type: "UInt16",
      count: 3,
      first_ns: S0,
      last_ns: at(170),
      timing: onChange(0),
      fields: [
        field("errors_counter.data", "uint", { role: "counter", label: "Errors", min: 0, max: 3 }),
      ],
    }),
    // true at 0 s, false at 20 s, true at 30 s
    topic("is_path_follower_enabled", {
      full_type: "std_msgs/Bool",
      short_type: "Bool",
      count: 3,
      first_ns: S0,
      last_ns: at(30),
      timing: onChange(0),
      fields: [field("is_path_follower_enabled.data", "bool", { role: "state", min: 0, max: 1 })],
    }),
    // (30, 0, 0) at 10 s and (1030, 0, 0) at 130 s; a Pose has a derived yaw
    topic("path_planner_set_goal", {
      full_type: "geometry_msgs/Pose",
      short_type: "Pose",
      count: 2,
      first_ns: at(10),
      last_ns: at(130),
      timing: onChange(10),
      fields: [
        ...position("path_planner_set_goal.position").map((f) =>
          f.field.endsWith(".x") ? { ...f, min: 30, max: 1030 } : f,
        ),
        ...quaternion("path_planner_set_goal.orientation"),
        ...attitude("path_planner_set_goal.orientation", ["yaw"]),
      ],
    }),
    // poses (0, 0), (15, 0), (30, 0) at 10 s; (1005, 0), (1030, 0) at 130 s and 175 s
    topic("path_planner_path", {
      full_type: "nav_msgs/Path",
      short_type: "Path",
      count: 3,
      first_ns: at(10),
      last_ns: at(175),
      has_stamp: true,
      timing: onChange(10),
      children: [
        {
          table: "path_planner_path__poses",
          field: "path_planner_path.poses[]",
          position: 1,
          fields: position("path_planner_path.poses[].pose.position", ["x", "y"]),
        },
      ],
    }),
    // the probe of m3_bins (not in the message registry): x, y, v floats without roles
    topic("probe", {
      full_type: "rde_test_msgs/Probe",
      short_type: "Probe",
      resolved_by: "header_name",
      count: 6,
      rate_hz: 1,
      first_ns: S0,
      last_ns: at(5),
      timing: periodic(1),
      fields: [
        field("probe.x", "float", { min: 1, max: 3 }),
        field("probe.y", "float", { min: 1, max: 3 }),
        field("probe.v", "float", { min: -90, max: -50 }),
      ],
    }),
  ],
};
