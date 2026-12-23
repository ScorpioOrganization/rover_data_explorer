import { describe, expect, it } from "vitest";
import { makeSchemaContext } from "../../model/schemaContext";
import { fieldInfo } from "../../test/fixtures/schema";
import { TEST_SCHEMA } from "../../views/common2d/testSchema";
import { overlayCandidates } from "../../views/map2d/overlays";
import type { Vec3 } from "../protocol";
import { overlayColors } from "./colors";

const pose = TEST_SCHEMA.topics.find((t) => t.entry === "robot_pose")!;
const position = (prefix: string) =>
  (["x", "y"] as const).map((a) => fieldInfo(`${prefix}.${a}`, "float", { role: `position_${a}` }));
const goal = (entry: string) => ({ ...pose, entry, fields: position(`${entry}.p`), children: [] });
const path = (entry: string) => ({
  ...pose,
  entry,
  fields: [],
  children: [
    { ...pose.children[0]!, field: `${entry}.poses[]`, table: `${entry}__poses`, fields: [] },
  ].map((c) => ({ ...c, fields: position(`${entry}.poses[]`) })),
});
const ctx = makeSchemaContext({
  ...TEST_SCHEMA,
  topics: [path("a_plan"), pose, goal("first_goal"), path("b_plan"), goal("second_goal")],
});
const palette: Vec3[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i / 10, 0, 0]);

describe("overlay colors", () => {
  it("gives each topic the colour it has on Map 2D, by its place in the schema", () => {
    // Map 2D colours its overlays by their place in this list: points, then lines
    expect(overlayCandidates(ctx, "robot_pose").map((c) => c.label)).toEqual([
      "first_goal",
      "second_goal",
      "a_plan",
      "b_plan",
    ]);
    expect(overlayColors(ctx, "robot_pose", palette)).toEqual({
      goals: { first_goal: palette[0], second_goal: palette[1] },
      paths: { a_plan: [palette[2]], b_plan: [palette[3]] },
    });
  });
});
