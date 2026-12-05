import { describe, expect, it } from "vitest";
import { testSchema } from "../test/fixtures/schema";
import { buildTree, type TreeNodeData } from "./buildTree";
import { filterTree } from "./search";

function ids(nodes: TreeNodeData[]): string[] {
  return nodes.flatMap((n) => [n.id, ...("children" in n ? ids(n.children) : [])]);
}

const tree = buildTree(testSchema);

describe("search", () => {
  it("returns the tree for an empty query", () => {
    expect(filterTree(tree, "")).toBe(tree);
    expect(filterTree(tree, "   ")).toBe(tree);
  });

  it("filters by field path and keeps ancestors", () => {
    const out = filterTree(tree, "restart");
    expect(ids(out)).toEqual([
      "rover_can_driver_devices_status",
      "rover_can_driver_devices_status.data[]",
      "rover_can_driver_devices_status.data[].restart_counter",
    ]);
  });

  it("matches message types", () => {
    const out = filterTree(tree, "PoseStamped");
    expect(out.map((n) => n.id)).toEqual(["robot_pose"]);
    // a topic matched by its type keeps all its fields
    expect(ids(out)).toContain("robot_pose.pose.position.z");
  });

  it("matches the entry name case insensitively", () => {
    expect(filterTree(tree, "VESC1").map((n) => n.id)).toEqual([
      "vesc1_current",
      "vesc1_temperature",
    ]);
  });

  it("keeps Built-in and Time for the query time", () => {
    expect(ids(filterTree(tree, "time"))).toEqual(["builtin", "@time"]);
  });

  it("does not match the internal column type", () => {
    expect(filterTree(tree, "uint")).toEqual([]);
    expect(filterTree(tree, "text")).toEqual([]);
  });

  it("returns nothing when nothing matches", () => {
    expect(filterTree(tree, "no such thing")).toEqual([]);
  });

  it("keeps the zero record topic when its name matches", () => {
    expect(filterTree(tree, "cancel_path").map((n) => n.id)).toEqual(["path_planner_cancel_path"]);
  });
});
