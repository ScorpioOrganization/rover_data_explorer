import { describe, expect, it } from "vitest";
import { makeSchemaContext } from "../../model/schemaContext";
import { TEST_SCHEMA } from "./testSchema";

const ctx = makeSchemaContext(TEST_SCHEMA);

describe("TEST_SCHEMA", () => {
  it("has the topics of m3_pose_gap and the probe of m3_bins", () => {
    expect(TEST_SCHEMA.topics.map((t) => t.entry).sort()).toEqual([
      "autonomy_manager_state",
      "errors_counter",
      "is_path_follower_enabled",
      "path_planner_path",
      "path_planner_set_goal",
      "ping_2_4_ghz",
      "probe",
      "robot_pose",
      "routerboard_base_link_2_4ghz",
      "vesc1_current",
    ]);
  });

  it("gives autonomy_manager_state.state the six labels of the message (R-M3-1)", () => {
    expect(ctx.field("autonomy_manager_state.state")?.enum_labels).toEqual([
      [0, "IDLE"],
      [1, "EXECUTE"],
      [2, "HALT"],
      [3, "RESUME"],
      [4, "FINISH"],
      [5, "CANCEL"],
    ]);
  });

  it("marks the derived fields of the pose topics and nothing else", () => {
    const derived = TEST_SCHEMA.topics.flatMap((t) =>
      [...t.fields, ...t.children.flatMap((c) => c.fields)].filter((f) => f.derived),
    );
    expect(derived.map((f) => f.field)).toEqual([
      "robot_pose.pose.orientation.yaw",
      "robot_pose.pose.orientation.pitch",
      "robot_pose.pose.orientation.roll",
      "robot_pose.pose.position.speed",
      "path_planner_set_goal.orientation.yaw",
    ]);
    expect(ctx.field("robot_pose.pose.position.speed")?.unit).toBe("m/s");
  });

  it("has position roles on robot_pose, the goal and the path poses", () => {
    expect(ctx.field("robot_pose.pose.position.x")?.role).toBe("position_x");
    expect(ctx.field("path_planner_set_goal.position.y")?.role).toBe("position_y");
    expect(ctx.field("path_planner_path.poses[].pose.position.x")?.role).toBe("position_x");
    expect(
      TEST_SCHEMA.topics.find((t) => t.entry === "path_planner_path")?.children[0]?.field,
    ).toBe("path_planner_path.poses[]");
  });

  it("has the float fields of probe without roles and signal_dbm with a unit", () => {
    expect(["x", "y", "v"].map((c) => ctx.field(`probe.${c}`)?.ty)).toEqual([
      "float",
      "float",
      "float",
    ]);
    expect(ctx.field("routerboard_base_link_2_4ghz.signal_dbm")?.unit).toBe("dBm");
    expect(ctx.field("routerboard_base_link_2_4ghz.link_up")?.ty).toBe("bool");
  });

  it("spans the 180 s session of m3_pose_gap", () => {
    expect((TEST_SCHEMA.end_ns - TEST_SCHEMA.start_ns) / 1e9).toBe(180);
    expect(ctx.holdS("robot_pose")).toBeCloseTo(2.5);
    expect(ctx.holdS("autonomy_manager_state")).toBeNull();
  });
});
