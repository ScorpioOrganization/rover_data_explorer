// A small session schema for frontend tests, shaped like the M1 cache writes it (and like the test
// session of M2.2): the session runs from S0 for 600 s.
import type { ColumnType } from "../../model/generated/ColumnType";
import type { FieldInfo } from "../../model/generated/FieldInfo";
import type { SessionSchema } from "../../model/generated/SessionSchema";
import type { TimingClass } from "../../model/generated/TimingClass";
import type { TopicInfo } from "../../model/generated/TopicInfo";

/** Session start in ns, the S0 of rde_query::test_support. */
export const S0 = 1_700_000_000_000_000_000;
/** Session length in seconds. */
export const SESSION_S = 600;
/** S0 + s seconds in ns. */
export function at(s: number): number {
  return S0 + Math.round(s * 1e9);
}

/** A field of `ref` (`<entry>.<path>`); the column is the path after the entry (or the child). */
export function fieldInfo(ref: string, ty: ColumnType, extra: Partial<FieldInfo> = {}): FieldInfo {
  const path = ref.slice(ref.indexOf(".") + 1);
  const column = path.includes("[].") ? path.slice(path.lastIndexOf("[].") + 3) : path;
  return {
    field: ref,
    column,
    ty,
    unit: null,
    label: null,
    enum_labels: null,
    role: null,
    derived: false,
    min: null,
    max: null,
    null_count: 0,
    ...extra,
  };
}

function periodic(median: number): { class: TimingClass; hold_s: number; decided_by: string } {
  return {
    class: { type: "periodic", median_interval_s: median },
    hold_s: 2.5 * median,
    decided_by: "data",
  };
}

// On change hold as M1.11 writes it: (session end - first sample) / 1e9, 0.0 without samples.
function onChange(firstNs: number | null): {
  class: TimingClass;
  hold_s: number;
  decided_by: string;
} {
  return {
    class: { type: "on_change" },
    hold_s: firstNs === null ? 0 : (at(SESSION_S) - firstNs) / 1e9,
    decided_by: "data",
  };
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
    timing: onChange(null),
    fields: [],
    children: [],
    notes: [],
    ...extra,
  };
}

export const AUTONOMY_STATE_LABELS: [number, string][] = [
  [0, "IDLE"],
  [1, "EXECUTE"],
  [2, "HALT"],
  [3, "RESUME"],
  [4, "FINISH"],
  [5, "CANCEL"],
];

export const testSchema: SessionSchema = {
  session_key: "00000000000000000000_2026-11-29_10_00_00-0123456789ab",
  start_ns: S0,
  end_ns: at(SESSION_S),
  topics: [
    topic("vesc1_current", {
      full_type: "std_msgs/Float64",
      short_type: "Float64",
      count: 1200,
      rate_hz: 2,
      first_ns: S0,
      last_ns: at(599.5),
      timing: periodic(0.5),
      fields: [fieldInfo("vesc1_current.data", "float", { unit: "A", min: -3, max: 42 })],
    }),
    topic("vesc1_temperature", {
      full_type: "std_msgs/Float64",
      short_type: "Float64",
      count: 60,
      rate_hz: 0.1,
      first_ns: S0,
      last_ns: at(590),
      timing: periodic(10),
      fields: [fieldInfo("vesc1_temperature.data", "float", { unit: "°C", min: 20, max: 61 })],
    }),
    topic("autonomy_manager_state", {
      full_type: "scorpio_interfaces/AutonomyManagerState",
      short_type: "AutonomyManagerState",
      count: 5,
      first_ns: at(10),
      last_ns: at(400),
      timing: onChange(at(10)),
      fields: [
        fieldInfo("autonomy_manager_state.state", "enum", {
          role: "state",
          enum_labels: AUTONOMY_STATE_LABELS,
          min: 0,
          max: 5,
        }),
      ],
    }),
    topic("robot_pose", {
      full_type: "geometry_msgs/PoseStamped",
      short_type: "PoseStamped",
      count: 6000,
      rate_hz: 10,
      first_ns: S0,
      last_ns: at(599.9),
      has_stamp: true,
      timing: periodic(0.1),
      fields: [
        fieldInfo("robot_pose.pose.position.x", "float", { unit: "m", role: "position_x" }),
        fieldInfo("robot_pose.pose.position.y", "float", { unit: "m", role: "position_y" }),
        fieldInfo("robot_pose.pose.position.z", "float", { unit: "m", role: "position_z" }),
      ],
    }),
    topic("rover_can_driver_devices_status", {
      full_type: "scorpio_interfaces/CanDevicesStatus",
      short_type: "CanDevicesStatus",
      count: 600,
      rate_hz: 1,
      first_ns: S0,
      last_ns: at(599),
      timing: periodic(1),
      children: [
        {
          table: "rover_can_driver_devices_status__data",
          field: "rover_can_driver_devices_status.data[]",
          position: 0,
          element_key: "device_name",
          fields: [
            fieldInfo("rover_can_driver_devices_status.data[].device_name", "text"),
            fieldInfo("rover_can_driver_devices_status.data[].restart_counter", "uint", {
              role: "counter",
              min: 0,
              max: 15,
            }),
          ],
        },
      ],
    }),
    topic("errors_counter", {
      full_type: "std_msgs/Int32",
      short_type: "Int32",
      count: 4,
      first_ns: at(5),
      last_ns: at(300),
      timing: onChange(at(5)),
      fields: [fieldInfo("errors_counter.data", "int", { role: "counter", min: 0, max: 3 })],
    }),
    // List fields (as sensor_msgs/JointState): a list column is no number, one element is
    // (`joint_states.position[0]`, R-M2-29).
    topic("joint_states", {
      full_type: "sensor_msgs/JointState",
      short_type: "JointState",
      count: 1200,
      rate_hz: 2,
      first_ns: S0,
      last_ns: at(599.5),
      has_stamp: true,
      timing: periodic(0.5),
      fields: [
        fieldInfo("joint_states.name", "text_list"),
        fieldInfo("joint_states.position", "float_list", { unit: "rad" }),
        fieldInfo("joint_states.velocity", "float_list", { unit: "rad/s" }),
      ],
    }),
    // A header only file: count 0, on change with hold 0.0, one Int field that exists in this
    // test schema only (as in M2.2; a real std_msgs/Empty topic has no fields).
    topic("path_planner_cancel_path", {
      full_type: "std_msgs/Empty",
      short_type: "Empty",
      count: 0,
      timing: onChange(null),
      fields: [fieldInfo("path_planner_cancel_path.structure_needs_at_least_one_member", "int")],
    }),
  ],
};
