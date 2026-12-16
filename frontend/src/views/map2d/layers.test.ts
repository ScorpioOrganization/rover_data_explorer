import { describe, expect, it } from "vitest";
import type { Encodings } from "../../model/generated/Encodings";
import type { SessionSchema } from "../../model/generated/SessionSchema";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { TEST_SCHEMA } from "../common2d";
import { accepts, defaults } from "./defaults";
import { layerSpecs, tooltipSpecs } from "./layers";
import { effectiveOverlays, overlayCandidates } from "./overlays";

const ctx = makeSchemaContext(TEST_SCHEMA);
const only = (...entries: string[]): SessionSchema => ({
  ...TEST_SCHEMA,
  topics: TEST_SCHEMA.topics.filter((t) => entries.includes(t.entry)),
});
const PX = "robot_pose.pose.position.x";
const PY = "robot_pose.pose.position.y";
const SIGNAL = "routerboard_base_link_2_4ghz.signal_dbm";
const GOAL = {
  id: "path_planner_set_goal",
  kind: "points",
  label: "path_planner_set_goal",
  x: "path_planner_set_goal.position.x",
  y: "path_planner_set_goal.position.y",
  visible: true,
};
const PLANNED = {
  id: "path_planner_path__poses",
  kind: "polyline",
  label: "path_planner_path",
  x: "path_planner_path.poses[].pose.position.x",
  y: "path_planner_path.poses[].pose.position.y",
  visible: true,
};

const plain = (field: string) => ({
  field,
  aggregate: null,
  bin: null,
  time_format: null,
  use_stamp: false,
});

describe("overlayCandidates", () => {
  it("offers goals as points and planned paths as polylines, a Path never as points", () => {
    expect(overlayCandidates(ctx, "robot_pose")).toEqual([GOAL, PLANNED]);
  });

  it("offers another pose switched off and not the topic of the view itself", () => {
    const list = overlayCandidates(ctx, "path_planner_set_goal");
    expect(list.map((o) => [o.id, o.visible])).toEqual([
      ["robot_pose", false],
      ["path_planner_path__poses", true],
    ]);
  });

  it("the style replaces the candidates, which are added switched off", () => {
    const spec = { ...defaults(ctx), style: { overlays: [{ ...PLANNED, id: "planned" }] } };
    expect(effectiveOverlays(spec, ctx)).toEqual([
      { ...PLANNED, id: "planned" },
      { ...GOAL, visible: false },
    ]);
    expect(effectiveOverlays(defaults(ctx), ctx)).toEqual([GOAL, PLANNED]);
  });
});

describe("defaults", () => {
  it("picks robot_pose positions with align null (one topic)", () => {
    const spec = defaults(ctx);
    expect(spec.kind).toBe("map2d");
    expect(spec.encodings.x?.field).toBe(PX);
    expect(spec.encodings.y.map((y) => y.field)).toEqual([PY]);
    expect(spec.encodings.color?.field).toBe("@time");
    expect(spec.align).toBeNull();
  });

  it("takes another topic with a position when there is no robot_pose", () => {
    const spec = defaults(makeSchemaContext(only("path_planner_set_goal", "vesc1_current")));
    expect(spec.encodings.x?.field).toBe(GOAL.x);
  });

  it("leaves x and y empty without position roles", () => {
    const e = defaults(makeSchemaContext(only("vesc1_current"))).encodings;
    expect([e.x, e.y, e.color]).toEqual([null, [], null]);
  });

  it("ignores child table position roles", () => {
    const e = defaults(makeSchemaContext(only("path_planner_path"))).encodings;
    expect([e.x, e.y]).toEqual([null, []]);
  });
});

describe("accepts", () => {
  const enc = (x: string, y: string): Encodings =>
    addFieldToSpec(addFieldToSpec(emptyViewSpec("map2d"), x, "x"), y, "y").encodings;
  it("needs numeric X and Y of one topic", () => {
    expect(accepts(enc(PX, PY), ctx)).toBe(true);
    expect(accepts(enc("probe.x", "probe.y"), ctx)).toBe(true);
    expect(accepts(enc(PX, "probe.y"), ctx)).toBe(false);
    expect(accepts(enc("@time", PY), ctx)).toBe(false);
    expect(accepts(enc("autonomy_manager_state.state", PY), ctx)).toBe(false);
    expect(accepts(emptyViewSpec("map2d").encodings, ctx)).toBe(false);
  });
});

describe("layerSpecs", () => {
  const binned = () => {
    const spec = addFieldToSpec(defaults(ctx), SIGNAL, "color");
    const bin = { width: 2 };
    const e = spec.encodings;
    return {
      ...spec,
      encodings: {
        ...e,
        x: e.x && { ...e.x, bin },
        y: e.y.map((y) => ({ ...y, bin })),
        color: e.color && { ...e.color, aggregate: "mean" as const },
      },
      align: {
        base: "routerboard_base_link_2_4ghz",
        method: "nearest" as const,
        tolerance_s: null,
      },
    };
  };

  it("adds a robot layer without bins and with derived yaw", () => {
    const spec = binned();
    const layers = layerSpecs(spec, ctx);
    expect(layers.map((l) => l.id)).toEqual([
      "main",
      "robot",
      `overlay:${GOAL.id}`,
      `overlay:${PLANNED.id}`,
    ]);
    expect(layers[0]?.spec).toBe(spec);
    const robot = layers[1]?.spec;
    expect(robot?.encodings.x).toMatchObject({ field: PX, bin: null });
    expect(robot?.encodings.y[0]).toMatchObject({ field: PY, bin: null });
    expect(robot?.encodings.color).toMatchObject({
      field: "robot_pose.pose.orientation.yaw",
      aggregate: null,
    });
    expect(robot?.align).toBeNull();
  });

  it("has no robot layer when it is switched off", () => {
    const spec = { ...defaults(ctx), style: { robot: false } };
    expect(layerSpecs(spec, ctx).map((l) => l.id)).not.toContain("robot");
  });

  it("adds visible overlays only", () => {
    const style = { overlays: [{ ...GOAL, visible: false }, PLANNED] };
    const layers = layerSpecs({ ...binned(), style }, ctx);
    expect(layers.map((l) => l.id)).toEqual(["main", "robot", `overlay:${PLANNED.id}`]);
    expect(layers[2]?.spec.encodings).toMatchObject({ x: { field: PLANNED.x }, color: null });
    expect(layers[2]?.spec.align).toBeNull();
  });

  it("leaves out an overlay whose topic is not in the session", () => {
    const small = makeSchemaContext(only("robot_pose"));
    const spec = { ...defaults(small), style: { overlays: [GOAL] } };
    expect(layerSpecs(spec, small).map((l) => l.id)).toEqual(["main", "robot"]);
  });

  it("context layers show their topic whatever the conditions exclude", () => {
    const [, robot, goal] = layerSpecs(binned(), ctx);
    for (const l of [robot, goal]) {
      expect(l?.spec.ignore_workspace_conditions).toBe(true);
      expect(l?.spec.filters).toEqual([]);
    }
  });

  it("reads each Tooltip field as the colour of the same rows", () => {
    const spec = addFieldToSpec(defaults(ctx), "ping_2_4_ghz.data", "tooltip");
    const [tip] = tooltipSpecs(spec, ctx);
    expect(tip?.spec.encodings.color?.field).toBe("ping_2_4_ghz.data");
    // the base of the main view, or the rows would be the ones of the ping topic
    expect(tip?.spec.align?.base).toBe("robot_pose");
    expect(tooltipSpecs(defaults(ctx), ctx)).toEqual([]);
  });

  it("a Tooltip query keeps the base topic and the header stamps of the main one", () => {
    const tooltip = { ...plain("ping_2_4_ghz.data"), use_stamp: true };
    const spec = binned();
    const e = spec.encodings;
    const color = e.color && { ...e.color, use_stamp: true };
    const own = { ...plain(SIGNAL), aggregate: "max" as const };
    const [ping, signal] = tooltipSpecs(
      { ...spec, encodings: { ...e, color, tooltip: [tooltip, own] } },
      ctx,
    );
    // the radio topic stays in the query and on its stamps; ping is on them in no other query
    expect(ping?.spec.encodings.size).toMatchObject({ field: SIGNAL, use_stamp: true });
    expect(ping?.spec.encodings.color).toMatchObject({ use_stamp: false });
    expect(signal?.spec.encodings.color).toMatchObject({ aggregate: "max", use_stamp: true });
  });

  it("a Tooltip query has an id per field and aggregate", () => {
    const tooltip = [
      { ...plain(SIGNAL), aggregate: "min" as const },
      { ...plain(SIGNAL), aggregate: "max" as const },
      { ...plain(SIGNAL), aggregate: "max" as const },
    ];
    const spec = defaults(ctx);
    const tips = tooltipSpecs({ ...spec, encodings: { ...spec.encodings, tooltip } }, ctx);
    expect(tips.map((l) => l.encoding.aggregate)).toEqual(["min", "max"]);
    expect(new Set(tips.map((l) => l.id)).size).toBe(2);
  });

  it("only the first Y decides the base topic", () => {
    const spec = defaults(ctx);
    const y = [...spec.encodings.y, plain("vesc1_current.data")];
    const [tip] = tooltipSpecs(
      { ...spec, encodings: { ...spec.encodings, y, tooltip: [plain("ping_2_4_ghz.data")] } },
      ctx,
    );
    expect(tip?.spec.encodings.y).toHaveLength(1);
    expect(tip?.spec.align?.base).toBe("robot_pose");
  });
});
