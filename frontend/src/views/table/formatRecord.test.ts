import { describe, expect, it } from "vitest";
import type { RecordTree } from "../../model/generated/RecordTree";
import { makeSchemaContext } from "../../model/schemaContext";
import { fieldInfo, testSchema } from "../../test/fixtures/schema";
import { formatRecordTree } from "./formatRecord";

const ctx = makeSchemaContext(testSchema);

function tree(entry: string, value: unknown, format = "rdm-yaml-v3"): RecordTree {
  return { entry, row: 4, t_ns: 0, stamp_ns: null, format, value };
}

describe("formatRecord", () => {
  it("indents nested messages by two", () => {
    const pose = tree("robot_pose", {
      header: { frame_id: "map" },
      pose: { position: { x: 1, y: 2.5, z: 0 } },
    });
    expect(formatRecordTree(pose, ctx.topic("robot_pose"))).toEqual([
      "header:",
      '  frame_id: "map"',
      "pose:",
      "  position:",
      "    x: 1.000000",
      "    y: 2.500000",
      "    z: 0.000000",
    ]);
  });

  it("writes arrays of messages as dash items", () => {
    const status = tree("rover_can_driver_devices_status", {
      data: [
        { device_name: "vesc1", restart_counter: 0 },
        { device_name: "vesc2", restart_counter: 3 },
      ],
    });
    expect(formatRecordTree(status, ctx.topic("rover_can_driver_devices_status"))).toEqual([
      "data:",
      '  - device_name: "vesc1"',
      "    restart_counter: 0",
      '  - device_name: "vesc2"',
      "    restart_counter: 3",
    ]);
  });

  it("writes lists of values on one line and floats in shortest form after v3", () => {
    const joints = tree(
      "joint_states",
      { name: ["a", "b"], position: [1, 0.25], velocity: [] },
      "rdm-yaml-v4",
    );
    expect(formatRecordTree(joints, ctx.topic("joint_states"))).toEqual([
      'name: ["a", "b"]',
      "position: [1.0, 0.25]",
      "velocity: []",
    ]);
  });

  it("writes non finite floats and numbers of unknown fields as they are", () => {
    const topic = {
      ...ctx.topic("vesc1_current")!,
      fields: [fieldInfo("vesc1_current.data", "float")],
    };
    expect(formatRecordTree(tree("vesc1_current", { data: "nan", extra: 3 }), topic)).toEqual([
      "data: nan",
      "extra: 3",
    ]);
    // without the topic a non integral number still takes the float rule
    expect(formatRecordTree(tree("x", { a: 0.5, b: 2, c: true }))).toEqual([
      "a: 0.500000",
      "b: 2",
      "c: true",
    ]);
  });
});
