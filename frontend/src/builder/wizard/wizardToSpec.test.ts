import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import "../../app/plugins";
import { useSessionStore } from "../../app/stores/sessionStore";
import i18n from "../../i18n";
import type { SchemaContext } from "../../model/schemaContext";
import { makeSchemaContext } from "../../model/schemaContext";
import { testCtx } from "../../test/viewTypes";
import { voxelCtx } from "../../test/voxels";
import { TEST_SCHEMA } from "../../views/common2d/testSchema";
import { positionTopics } from "../../views/map2d/defaults";
import { getViewType, markOf } from "../../views/registry";
import { describeAnswers, fieldChoices, fieldsReady, type WizardAnswers } from "./answers";
import { GoalStep } from "./steps/GoalStep";
import { wizardToSpec } from "./wizardToSpec";

const ctx = makeSchemaContext(TEST_SCHEMA);
const POSE_X = "robot_pose.pose.position.x";
const POSE_Y = "robot_pose.pose.position.y";
const PING = "ping_2_4_ghz.data";
const SIGNAL = "routerboard_base_link_2_4ghz.signal_dbm";
const STATE = "autonomy_manager_state.state";

/** The session with only these topics. */
function only(...entries: string[]): SchemaContext {
  const topics = TEST_SCHEMA.topics.filter((t) => entries.includes(t.entry));
  return makeSchemaContext({ ...TEST_SCHEMA, topics });
}

describe("wizardToSpec", () => {
  it("over_time makes a time series of the fields", () => {
    const spec = wizardToSpec({ goal: "over_time", fields: [PING, SIGNAL] }, ctx);
    expect(spec.kind).toBe("timeseries");
    expect(spec.encodings.y.map((e) => e.field)).toEqual([PING, SIGNAL]);
  });

  it("over_time of fields of one topic has align null", () => {
    const fields = ["robot_pose.pose.position.speed", POSE_X];
    expect(wizardToSpec({ goal: "over_time", fields }, ctx).align).toBeNull();
  });

  it("over_position heatmap uses 2 m cells, mean and aligns on the value topic", () => {
    const spec = wizardToSpec({ goal: "over_position", fields: [PING] }, ctx);
    expect(spec.kind).toBe("map2d");
    expect(spec.encodings.x).toMatchObject({ field: POSE_X, bin: { width: 2 } });
    expect(spec.encodings.y).toEqual([
      expect.objectContaining({ field: POSE_Y, bin: { width: 2 } }),
    ]);
    expect(spec.encodings.color).toMatchObject({ field: PING, aggregate: "mean" });
    expect(spec.align).toEqual({ base: "ping_2_4_ghz", method: "nearest", tolerance_s: null });
  });

  it("over_position heatmap takes the cell size and the aggregate", () => {
    const spec = wizardToSpec(
      { goal: "over_position", fields: [PING], aggregate: "max", cellSize: 0.5 },
      ctx,
    );
    expect(spec.encodings.x?.bin).toEqual({ width: 0.5 });
    expect(spec.encodings.y[0]?.bin).toEqual({ width: 0.5 });
    expect(spec.encodings.color?.aggregate).toBe("max");
  });

  it("over_position path colours robot_pose by the field", () => {
    const spec = wizardToSpec({ goal: "over_position", fields: [PING], display: "path" }, ctx);
    expect(spec.kind).toBe("map2d");
    expect(spec.encodings.x).toMatchObject({ field: POSE_X, bin: null });
    expect(spec.encodings.y[0]).toMatchObject({ field: POSE_Y, bin: null });
    expect(spec.encodings.color).toMatchObject({ field: PING, aggregate: null });
    expect(spec.align?.base).toBe("robot_pose");
  });

  it("over_position takes the position of the chosen topic", () => {
    const spec = wizardToSpec(
      { goal: "over_position", fields: [PING], positionEntry: "path_planner_set_goal" },
      ctx,
    );
    expect(spec.encodings.x?.field).toBe("path_planner_set_goal.position.x");
  });

  it("over_position without a position topic throws", () => {
    const answers: WizardAnswers = { goal: "over_position", fields: [PING] };
    expect(() => wizardToSpec(answers, only("ping_2_4_ghz"))).toThrow(/position/);
  });

  it("compare makes a scatter of two fields", () => {
    const spec = wizardToSpec({ goal: "compare", fields: [SIGNAL, PING] }, ctx);
    expect(spec.kind).toBe("scatter");
    expect(spec.encodings.x?.field).toBe(SIGNAL);
    expect(spec.encodings.y.map((e) => e.field)).toEqual([PING]);
  });

  it("distribution makes a histogram with automatic bins", () => {
    const spec = wizardToSpec({ goal: "distribution", fields: [PING] }, ctx);
    expect(spec.kind).toBe("histogram");
    expect(spec.encodings.x).toMatchObject({ field: PING, bin: null });
    const wide = wizardToSpec({ goal: "distribution", fields: [PING], binWidth: 5 }, ctx);
    expect(wide.encodings.x?.bin).toEqual({ width: 5 });
    // a state has one bar per value
    const state = wizardToSpec({ goal: "distribution", fields: [STATE], binWidth: 5 }, ctx);
    expect(state.encodings.x?.bin).toBeNull();
  });

  it("table and events build on emptyViewSpec", () => {
    const table = wizardToSpec({ goal: "table", fields: ["path_planner_set_goal"] }, ctx);
    expect(table.kind).toBe("table");
    const goal = ctx.topic("path_planner_set_goal");
    expect(table.encodings.y.map((e) => e.field)).toEqual(goal?.fields.map((f) => f.field));
    const fields = [STATE, "errors_counter.data"];
    const events = wizardToSpec({ goal: "events", fields }, ctx);
    expect(events.kind).toBe("events");
    expect(events.encodings.y.map((e) => e.field)).toEqual(fields);
    expect(events.align).toBeNull();
  });

  it("a table of a topic with messages in a list only shows the list", () => {
    const table = wizardToSpec({ goal: "table", fields: ["path_planner_path"] }, ctx);
    expect(table.encodings.y.map((e) => e.field)).toEqual([
      "path_planner_path.poses[].pose.position.x",
      "path_planner_path.poses[].pose.position.y",
    ]);
  });

  it("every goal gives a view its type accepts and reads back as the mark that was meant", () => {
    const cases: [WizardAnswers, string][] = [
      [{ goal: "over_time", fields: [PING] }, "line"],
      [{ goal: "over_position", fields: [PING] }, "heatmap"],
      [{ goal: "over_position", fields: [PING], display: "path" }, "path"],
      [{ goal: "compare", fields: [SIGNAL, PING] }, "scatter"],
      [{ goal: "distribution", fields: [PING] }, "histogram"],
      [{ goal: "table", fields: ["robot_pose"] }, "table"],
      [{ goal: "events", fields: [STATE] }, "events"],
    ];
    // markOf reads the schema of the open session
    useSessionStore.setState({ key: "k", schema: TEST_SCHEMA, ctx });
    for (const [answers, mark] of cases) {
      const spec = wizardToSpec(answers, ctx);
      expect(getViewType(spec.kind)?.accepts(spec.encodings, ctx), mark).toBe(true);
      expect(markOf(spec), mark).toBe(mark);
    }
  });
});

describe("fieldChoices", () => {
  it("over_position offers numeric and bool fields only", () => {
    const fields = fieldChoices("over_position", ctx);
    expect(fields).toContain(PING);
    expect(fields).toContain("routerboard_base_link_2_4ghz.link_up");
    expect(fields).not.toContain(STATE);
    expect(fields).not.toContain("routerboard_base_link_2_4ghz.ip_address");
    expect(fields).not.toContain("@time");
  });

  it("leaves out fields of message lists, whose elements a view would mix", () => {
    for (const goal of ["over_time", "over_position", "compare", "distribution"] as const) {
      const fields = [...fieldChoices(goal, testCtx), ...fieldChoices(goal, ctx)];
      expect(fields.length, goal).toBeGreaterThan(0);
      expect(
        fields.filter((f) => f.includes("[]")),
        goal,
      ).toEqual([]);
    }
  });

  it("over_position ignores child table position roles", () => {
    const planned = only("path_planner_path", "ping_2_4_ghz");
    expect(positionTopics(planned)).toEqual([]);
    expect(positionTopics(ctx)).toEqual(["robot_pose", "path_planner_set_goal"]);
  });

  it("over_time and distribution offer numbers, states and flags but no text", () => {
    for (const goal of ["over_time", "distribution"] as const) {
      const fields = fieldChoices(goal, ctx);
      expect(fields).toContain(PING);
      expect(fields).toContain(STATE);
      expect(fields).toContain("is_path_follower_enabled.data");
      expect(fields).not.toContain("routerboard_base_link_2_4ghz.ip_address");
      expect(fields).not.toContain("@time");
    }
  });

  it("offers element [0] of a list of numbers", () => {
    const fields = fieldChoices("over_time", testCtx);
    expect(fields).toContain("joint_states.position[0]");
    expect(fields).not.toContain("joint_states.position");
  });

  it("compare offers Time too", () => {
    expect(fieldChoices("compare", ctx)).toContain("@time");
  });

  it("events offers states, flags and counters only", () => {
    expect(fieldChoices("events", ctx)).toEqual([
      "routerboard_base_link_2_4ghz.router_connected",
      "routerboard_base_link_2_4ghz.link_up",
      STATE,
      "errors_counter.data",
      "is_path_follower_enabled.data",
    ]);
  });

  it("table offers topics", () => {
    expect(fieldChoices("table", ctx)).toEqual(TEST_SCHEMA.topics.map((t) => t.entry));
  });
});

describe("wizard map3d", () => {
  const voxels = voxelCtx("voxels_b", "voxels_a");
  const answers: WizardAnswers = { goal: "map3d", fields: [] };

  it("map3d makes a scene3d view", () => {
    const spec = wizardToSpec(answers, voxels);
    expect(spec.kind).toBe("scene3d");
    expect(spec.align?.base).toBe("voxels_a");
    expect(spec.style).toMatchObject({ colorMode: "height", mapTime: "playhead" });
    expect(fieldsReady(answers)).toBe(true);
    expect(describeAnswers(answers, voxels, i18n.t)).toBe("3D view of the voxel map of voxels_a");
  });

  it("map3d is disabled without voxel data", () => {
    const show = (c: SchemaContext) =>
      render(createElement(GoalStep, { goal: null, ctx: c, onPick: () => {} }));
    const without = show(ctx);
    const card = screen.getByRole("button", { name: /3D map/ });
    expect(card).toBeDisabled();
    expect(card).toHaveTextContent("This session has no voxel map data");
    without.unmount();
    show(voxels);
    expect(screen.getByRole("button", { name: /3D map/ })).toBeEnabled();
  });
});

describe("describeAnswers", () => {
  const say = (a: WizardAnswers) => describeAnswers(a, ctx, i18n.t);

  it("describes a heatmap", () => {
    expect(say({ goal: "over_position", fields: [PING] })).toBe(
      "Heatmap of ping_2_4_ghz.data (mean per 2 m cell) on robot_pose",
    );
  });

  it("describes the other goals", () => {
    expect(say({ goal: "over_time", fields: [PING, SIGNAL] })).toBe(
      `Line chart of ${PING}, ${SIGNAL} over time`,
    );
    expect(say({ goal: "over_position", fields: [PING], display: "path" })).toBe(
      `Path of robot_pose coloured by ${PING}`,
    );
    expect(say({ goal: "compare", fields: ["@time", PING] })).toBe(
      `Scatter of ${PING} (Y) against Time (X)`,
    );
    expect(say({ goal: "distribution", fields: [PING] })).toBe(
      `Histogram of ${PING} (automatic bins)`,
    );
    expect(say({ goal: "distribution", fields: [PING], binWidth: 5 })).toBe(
      `Histogram of ${PING} (bins of 5 ms)`,
    );
    expect(say({ goal: "distribution", fields: [STATE] })).toBe(
      `Histogram of ${STATE} (one bar per value)`,
    );
    expect(say({ goal: "table", fields: ["robot_pose"] })).toBe(
      "Table of the records of robot_pose",
    );
    expect(say({ goal: "table", fields: ["path_planner_path"] })).toBe(
      "Table of the elements of path_planner_path.poses[]",
    );
    expect(say({ goal: "events", fields: [STATE] })).toBe(`Events and states of ${STATE}`);
  });
});
