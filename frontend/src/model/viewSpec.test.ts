import { afterEach, describe, expect, it, vi } from "vitest";
import type { Condition } from "./generated/Condition";
import type { Encoding } from "./generated/Encoding";
import type { Encodings } from "./generated/Encodings";
import type { SessionSchema } from "./generated/SessionSchema";
import type { ViewSpec } from "./generated/ViewSpec";
import { testSchema } from "../test/fixtures/schema";
import {
  addFieldToSpec,
  defaultBaseEntry,
  emptyViewSpec,
  encodingEntries,
  needsAlign,
  removeFieldFromSpec,
  specEntries,
  specFieldRefs,
  normalizeAlign,
} from "./viewSpec";

function enc(field: string): Encoding {
  return { field, aggregate: null, bin: null, time_format: null, use_stamp: false };
}

function spec(encodings: Partial<Encodings>, filters: Condition[] = []): ViewSpec {
  const s = emptyViewSpec();
  return { ...s, encodings: { ...s.encodings, ...encodings }, filters };
}

function compare(id: string, field: string): Condition {
  return {
    id,
    expr: { type: "compare", field, op: ">", value: 1 },
    min_duration_s: null,
    mode: "only",
    enabled: true,
  };
}

// Same shape as the Rust tests: topics with a count only.
function schema(topics: [string, number][]): SessionSchema {
  const base = testSchema.topics[0]!;
  return {
    ...testSchema,
    topics: topics.map(([entry, count]) => ({ ...base, entry, count })),
  };
}

const ys = (s: ViewSpec) => s.encodings.y.map((e) => e.field);

describe("viewSpec", () => {
  it("emptyViewSpec has version 1, a fresh id and no fields", () => {
    const a = emptyViewSpec();
    const b = emptyViewSpec("table");
    expect(a.spec_version).toBe(1);
    expect(a.kind).toBe("timeseries");
    expect(b.kind).toBe("table");
    expect(a.id).not.toBe(b.id);
    expect(a.title).toBe("");
    expect(a.style).toEqual({});
    expect(a.time).toEqual({ scope: "global" });
    expect(specFieldRefs(a)).toEqual([]);
  });

  it("field refs follow shelf order, as in Rust", () => {
    const s = spec({ x: enc("@time"), y: [enc("a.x"), enc("b.y")], color: enc("c.z") }, [
      compare("f", "d.w"),
    ]);
    expect(specFieldRefs(s)).toEqual(["@time", "a.x", "b.y", "c.z", "d.w"]);
    expect(specEntries(s)).toEqual(["a", "b", "c", "d"]);
    expect(encodingEntries(s)).toEqual(["a", "b", "c"]);
    const all = spec(
      {
        x: enc("a.x"),
        y: [enc("b.y")],
        color: enc("c.z"),
        size: enc("d.s"),
        split: enc("e.s"),
        tooltip: [enc("f.t"), enc("a.q")],
      },
      [
        {
          ...compare("area", "unused.x"),
          expr: { type: "in_area", x: "g.x", y: "h.y", x0: 0, x1: 1, y0: 0, y1: 1 },
        },
      ],
    );
    expect(specFieldRefs(all)).toEqual([
      "a.x",
      "b.y",
      "c.z",
      "d.s",
      "e.s",
      "f.t",
      "a.q",
      "g.x",
      "h.y",
    ]);
    expect(specEntries(all)).toEqual(["a", "b", "c", "d", "e", "f", "g", "h"]);
    expect(encodingEntries(all)).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("defaultBaseEntry prefers color, then densest y", () => {
    const colored = spec({
      y: [enc("vesc1_current.data")],
      color: enc("robot_pose.pose.position.x"),
    });
    expect(
      defaultBaseEntry(
        colored,
        schema([
          ["vesc1_current", 1200],
          ["robot_pose", 10],
        ]),
      ),
    ).toBe("robot_pose");

    const s = spec({ y: [enc("vesc1_temperature.data"), enc("vesc1_current.data")] });
    expect(
      defaultBaseEntry(
        s,
        schema([
          ["vesc1_temperature", 60],
          ["vesc1_current", 1200],
        ]),
      ),
    ).toBe("vesc1_current");
    expect(
      defaultBaseEntry(
        s,
        schema([
          ["vesc1_temperature", 60],
          ["vesc1_current", 60],
        ]),
      ),
    ).toBe("vesc1_temperature");
    // entries missing from the schema count 0
    expect(defaultBaseEntry(s, schema([["vesc1_current", 5]]))).toBe("vesc1_current");
    expect(defaultBaseEntry(s, schema([]))).toBe("vesc1_temperature");

    const others = spec({ x: enc("@time"), size: enc("s.v"), tooltip: [enc("t.v")] });
    expect(defaultBaseEntry(others, schema([]))).toBe("s");
    expect(defaultBaseEntry(spec({ x: enc("@time") }), schema([]))).toBeNull();
  });

  it("addFieldToSpec puts @time on x, then tooltip", () => {
    const once = addFieldToSpec(emptyViewSpec(), "@time");
    expect(once.encodings.x?.field).toBe("@time");
    const twice = addFieldToSpec(once, "@time");
    expect(twice.encodings.x?.field).toBe("@time");
    expect(twice.encodings.tooltip.map((e) => e.field)).toEqual(["@time"]);
  });

  it("addFieldToSpec appends to y without duplicates", () => {
    const start = emptyViewSpec();
    let s = addFieldToSpec(start, "vesc1_current.data");
    s = addFieldToSpec(s, "vesc1_temperature.data");
    s = addFieldToSpec(s, "vesc1_current.data");
    expect(ys(s)).toEqual(["vesc1_current.data", "vesc1_temperature.data"]);
    expect(s.encodings.y[0]).toEqual(enc("vesc1_current.data"));
    expect(ys(start)).toEqual([]); // the input is not changed
  });

  it("addFieldToSpec with a shelf sets single shelves and appends to lists", () => {
    let s = addFieldToSpec(emptyViewSpec(), "autonomy_manager_state.state", "split");
    expect(s.encodings.split?.field).toBe("autonomy_manager_state.state");
    s = addFieldToSpec(s, "errors_counter.data", "split");
    expect(s.encodings.split?.field).toBe("errors_counter.data");
    s = addFieldToSpec(s, "vesc1_current.data", "tooltip");
    s = addFieldToSpec(s, "vesc1_current.data", "tooltip");
    expect(s.encodings.tooltip.map((e) => e.field)).toEqual(["vesc1_current.data"]);
    // the filter shelf holds conditions: a field alone does not change the spec
    expect(addFieldToSpec(s, "vesc1_current.data", "filter")).toBe(s);
  });

  it("removeFieldFromSpec removes by shelf and index", () => {
    let s = spec({ x: enc("@time"), y: [enc("a.x"), enc("b.y")], color: enc("c.z") }, [
      compare("f1", "d.w"),
      compare("f2", "e.w"),
    ]);
    s = removeFieldFromSpec(s, "y", 0);
    expect(ys(s)).toEqual(["b.y"]);
    s = removeFieldFromSpec(s, "x", 0);
    expect(s.encodings.x).toBeNull();
    s = removeFieldFromSpec(s, "color", 0);
    expect(s.encodings.color).toBeNull();
    s = removeFieldFromSpec(s, "filter", 1);
    expect(s.filters.map((f) => f.id)).toEqual(["f1"]);
  });

  it("needsAlign is true for two topics only", () => {
    expect(needsAlign(spec({ y: [enc("robot_pose.pose.position.x")] }))).toBe(false);
    expect(
      needsAlign(
        spec({
          x: enc("@time"),
          y: [enc("robot_pose.pose.position.x"), enc("robot_pose.pose.position.y")],
        }),
      ),
    ).toBe(false);
    expect(
      needsAlign(spec({ y: [enc("vesc1_current.data"), enc("vesc1_temperature.data")] })),
    ).toBe(true);
    // filters do not count
    expect(
      needsAlign(spec({ y: [enc("vesc1_current.data")] }, [compare("f", "errors_counter.data")])),
    ).toBe(false);
  });
});

describe("emptyViewSpec on a page that is not a secure context", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("makes an id without crypto.randomUUID (http to a host other than localhost)", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: real.getRandomValues.bind(real) });
    expect(emptyViewSpec().id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("normalizeAlign", () => {
  it("a scene3d view keeps align.base through load and edit", () => {
    const scene: ViewSpec = {
      ...spec({}),
      kind: "scene3d",
      align: { base: "voxel_map", method: "nearest", tolerance_s: null },
    };
    // load (keepViewValid) and every edit (keepAlignValid) both go through normalizeAlign
    expect(normalizeAlign(scene, testSchema).align?.base).toBe("voxel_map");
    const coloured = addFieldToSpec(scene, "robot_pose.pose.position.speed", "color");
    expect(normalizeAlign(coloured, testSchema).align?.base).toBe("voxel_map");
    expect(normalizeAlign(coloured, null).align?.base).toBe("voxel_map");
  });
});
