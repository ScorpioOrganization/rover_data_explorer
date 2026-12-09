import { describe, expect, it } from "vitest";
import { testSchema } from "../test/fixtures/schema";
import { buildTree, topicRateLabel, type TreeNodeData } from "./buildTree";
import i18n from "../i18n";

function find(nodes: TreeNodeData[], id: string): TreeNodeData | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    if ("children" in n) {
      const hit = find(n.children, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

function childrenOf(n: TreeNodeData | undefined): TreeNodeData[] {
  return n && "children" in n ? n.children : [];
}

describe("buildTree", () => {
  it("puts Built-in with Time first", () => {
    const nodes = buildTree(testSchema);
    expect(nodes[0]?.kind).toBe("builtin");
    expect(childrenOf(nodes[0])).toEqual([{ kind: "time", id: "@time", field: "@time" }]);
  });

  it("sorts topics by entry name after Built-in, topics without records last", () => {
    const topics = buildTree(testSchema).slice(1);
    const entries = topics.map((n) => n.id);
    const empty = (n: TreeNodeData) => n.kind === "topic" && n.topic.count === 0;
    const withRecords = topics.filter((n) => !empty(n)).map((n) => n.id);
    const without = topics.filter(empty).map((n) => n.id);
    expect(without).toEqual(["path_planner_cancel_path"]);
    expect(entries).toEqual([...[...withRecords].sort(), ...[...without].sort()]);
    expect(entries.length).toBe(testSchema.topics.length);
  });

  it("puts an empty topic between two named ones after both", () => {
    const base = testSchema.topics[0]!;
    const schema = {
      ...testSchema,
      topics: [
        { ...base, entry: "a_topic", count: 5 },
        { ...base, entry: "b_empty", count: 0, short_type: null, full_type: null },
        { ...base, entry: "c_topic", count: 7 },
      ],
    };
    expect(
      buildTree(schema)
        .slice(1)
        .map((n) => n.id),
    ).toEqual(["a_topic", "c_topic", "b_empty"]);
  });

  it("nests dotted paths", () => {
    const nodes = buildTree(testSchema);
    const pose = find(nodes, "robot_pose.pose");
    expect(pose).toMatchObject({ kind: "group", label: "pose" });
    const position = find(nodes, "robot_pose.pose.position");
    expect(position).toMatchObject({ kind: "group", label: "position" });
    const x = find(nodes, "robot_pose.pose.position.x");
    expect(x).toMatchObject({ kind: "field", field: "robot_pose.pose.position.x", label: "x" });
    expect(childrenOf(position).map((c) => c.id)).toEqual([
      "robot_pose.pose.position.x",
      "robot_pose.pose.position.y",
      "robot_pose.pose.position.z",
    ]);
  });

  it("puts a one segment field directly under its topic", () => {
    const f = find(buildTree(testSchema), "vesc1_current.data");
    expect(f).toMatchObject({ kind: "field", label: "data" });
    expect(childrenOf(find(buildTree(testSchema), "vesc1_current")).map((c) => c.id)).toEqual([
      "vesc1_current.data",
    ]);
  });

  it("adds child tables as data[] nodes", () => {
    const nodes = buildTree(testSchema);
    const child = find(nodes, "rover_can_driver_devices_status.data[]");
    expect(child).toMatchObject({ kind: "child", label: "data[]" });
    expect(childrenOf(child).map((c) => (c.kind === "field" ? c.label : c.kind))).toEqual([
      "device_name",
      "restart_counter",
    ]);
  });

  it("keeps the zero record topic", () => {
    const t = find(buildTree(testSchema), "path_planner_cancel_path");
    expect(t).toMatchObject({ kind: "topic" });
    expect(t?.kind === "topic" && t.topic.count).toBe(0);
  });
});

describe("topicRateLabel", () => {
  const byEntry = (e: string) => testSchema.topics.find((t) => t.entry === e)!;
  it("shows a rate with one decimal", () => {
    expect(topicRateLabel(byEntry("vesc1_current"))).toBe("2.0 Hz");
    expect(topicRateLabel(byEntry("robot_pose"))).toBe("10.0 Hz");
  });
  it("keeps two significant digits of a slow rate", () => {
    expect(topicRateLabel(byEntry("vesc1_temperature"))).toBe("0.10 Hz");
  });
  it("says on change without a rate", () => {
    expect(topicRateLabel(byEntry("autonomy_manager_state"))).toBe(i18n.t("datatree.onChange"));
    expect(topicRateLabel(byEntry("autonomy_manager_state"))).toBe("on change");
  });
});
