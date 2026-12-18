import { describe, expect, it } from "vitest";
import type { Condition } from "../../model/generated/Condition";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { Workspace } from "../../model/generated/Workspace";
import { S0, at, testSchema } from "../../test/fixtures/schema";
import { enc, specOf } from "../../test/viewTypes";
import { registerView } from "../../views/registry";
import { eventsType } from "../../views/events";
import { importWorkspace, workspaceFileName } from "./importWorkspace";

registerView(eventsType);

const KEY = testSchema.session_key;

function condition(id: string, field: string): Condition {
  return {
    id,
    expr: { type: "compare", field, op: ">", value: 1 },
    min_duration_s: null,
    mode: "highlight",
    enabled: true,
  };
}

function workspace(extra: Partial<Workspace> = {}): Workspace {
  return {
    workspace_version: 1,
    name: "mine",
    session_key: "other_session",
    layout: null,
    views: [],
    conditions: [],
    window: null,
    playhead_ns: null,
    revision: 0,
    ...extra,
  };
}

const text = (ws: unknown) => JSON.stringify(ws);

function ok(ws: unknown) {
  const r = importWorkspace(text(ws), testSchema, KEY);
  if (!r.ok) throw new Error(`import failed: ${r.error}`);
  return r;
}

describe("importWorkspace", () => {
  it("lists topics missing in this session", () => {
    const view = specOf("timeseries", {
      y: [enc("gnss_fix.latitude"), enc("vesc1_current.data"), enc("gnss_fix.longitude")],
    });
    const r = ok(workspace({ views: [view] }));
    expect(r.missingEntries).toEqual(["gnss_fix"]);
    expect(r.workspace.views.map((v) => v.id)).toEqual([view.id]);
    expect(r.dropped).toEqual([]);
  });

  it("lists conditions on missing topics", () => {
    const view: ViewSpec = {
      ...specOf("timeseries", { y: [enc("vesc1_current.data")] }),
      filters: [condition("f1", "battery_voltage.data"), condition("f2", "vesc1_current.data")],
    };
    const r = ok(
      workspace({
        views: [view],
        conditions: [condition("c1", "gnss_fix.latitude"), condition("c2", "errors_counter.data")],
      }),
    );
    expect(r.brokenConditions).toEqual(["c1", "f1"]);
    expect(r.missingEntries).toEqual(["battery_voltage", "gnss_fix"]);
  });

  it("rejects workspace_version 2", () => {
    expect(importWorkspace(text(workspace({ workspace_version: 2 })), testSchema, KEY)).toEqual({
      ok: false,
      error: "unsupported_version",
      found: 2,
    });
    const oldView = { ...specOf("timeseries", {}), spec_version: 3 };
    expect(importWorkspace(text(workspace({ views: [oldView] })), testSchema, KEY)).toEqual({
      ok: false,
      error: "unsupported_version",
      found: 3,
    });
  });

  it("rejects text that is not JSON", () => {
    expect(importWorkspace("{ not json", testSchema, KEY)).toEqual({
      ok: false,
      error: "not_json",
    });
    for (const other of ["[]", "42", "null", '{"name":"x"}', '{"workspace_version":1}']) {
      expect(importWorkspace(other, testSchema, KEY), other).toEqual({
        ok: false,
        error: "not_workspace",
      });
    }
  });

  it("replaces the session key and drops a window outside the session", () => {
    const outside = ok(
      workspace({ window: { t0_ns: at(500), t1_ns: at(900) }, playhead_ns: at(-10) }),
    );
    expect(outside.workspace.session_key).toBe(KEY);
    expect(outside.workspace.name).toBe("default");
    expect(outside.workspace.window).toBeNull();
    expect(outside.workspace.playhead_ns).toBeNull();

    // small times, so end_ns + 1 differs from end_ns as a number
    const small = { ...testSchema, start_ns: 1000, end_ns: 2000 };
    const playhead = (p: number) => {
      const r = importWorkspace(text(workspace({ playhead_ns: p })), small, KEY);
      return r.ok ? r.workspace.playhead_ns : "failed";
    };
    expect(playhead(2001)).toBeNull();
    expect(playhead(2000)).toBe(2000);
    expect(playhead(1000)).toBe(1000);

    const inside = ok(workspace({ window: { t0_ns: S0, t1_ns: at(60) }, playhead_ns: at(30) }));
    expect(inside.workspace.window).toEqual({ t0_ns: S0, t1_ns: at(60) });
    expect(inside.workspace.playhead_ns).toBe(at(30));
  });

  it("drops views and conditions it cannot read and says so", () => {
    const good = specOf("timeseries", { y: [enc("vesc1_current.data")] });
    const r = ok(
      workspace({
        views: [
          good,
          { ...specOf("timeseries", {}), title: "Weird", kind: "pie" as never },
          { ...specOf("timeseries", {}), title: "Bad y", encodings: { y: "x" } as never },
          { ...good, title: "Same id" },
          "not a view" as never,
        ],
        conditions: [
          condition("c1", "vesc1_current.data"),
          { ...condition("c2", "vesc1_current.data"), mode: "sometimes" as never },
        ],
        layout: "not a layout",
      }),
    );
    expect(r.workspace.views.map((v) => v.id)).toEqual([good.id]);
    expect(r.workspace.conditions.map((c) => c.id)).toEqual(["c1"]);
    expect(r.workspace.layout).toBeNull();
    expect(r.dropped).toHaveLength(5);
    expect(r.dropped.join("\n")).toMatch(/Weird/);
  });

  it("an imported condition with in and a scalar value is dropped", () => {
    const inList = (id: string, value: unknown): Condition => ({
      ...condition(id, "vesc1_current.data"),
      expr: { type: "compare", field: "vesc1_current.data", op: "in", value: value as never },
    });
    const r = ok(
      workspace({
        conditions: [
          inList("list", [1, 2]),
          inList("scalar", 1),
          {
            ...condition("cmp_list", "vesc1_current.data"),
            expr: { type: "compare", field: "vesc1_current.data", op: ">", value: [1] as never },
          },
          {
            ...condition("changed_text", "vesc1_current.data"),
            expr: { type: "compare", field: "vesc1_current.data", op: "changed", value: "a" },
          },
          {
            ...condition("changed_null", "vesc1_current.data"),
            expr: { type: "compare", field: "vesc1_current.data", op: "changed", value: null },
          },
        ],
      }),
    );
    expect(r.workspace.conditions.map((c) => c.id)).toEqual(["list", "changed_null"]);
    expect(r.dropped).toHaveLength(3);
  });

  it("drops a condition with an empty id", () => {
    const r = ok(workspace({ conditions: [condition("", "vesc1_current.data")] }));
    expect(r.workspace.conditions).toEqual([]);
    expect(r.dropped).toHaveLength(1);
  });

  it("drops a repeated condition id within one list", () => {
    const r = ok(
      workspace({
        conditions: [condition("c1", "vesc1_current.data"), condition("c1", "vesc1_current.data")],
      }),
    );
    expect(r.workspace.conditions.map((c) => c.id)).toEqual(["c1"]);
    expect(r.dropped).toHaveLength(1);
  });

  it("gives a condition id that another list has a new id (RDE 0.1.0 copied filter ids)", () => {
    const filtered = (id: string): ViewSpec => ({
      ...specOf("timeseries", { y: [enc("vesc1_current.data")] }),
      id,
      filters: [condition("c1", "vesc1_current.data")],
    });
    const r = ok(
      workspace({
        views: [filtered("a"), filtered("b")],
        conditions: [condition("c1", "vesc1_current.data")],
      }),
    );
    const ids = [
      ...r.workspace.conditions.map((c) => c.id),
      ...r.workspace.views.flatMap((v) => v.filters.map((c) => c.id)),
    ];
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(ids[0]).toBe("c1");
    expect(r.dropped).toEqual([]);
  });

  it("drops unknown keys and fills a missing style", () => {
    const view = { ...specOf("timeseries", { y: [enc("vesc1_current.data")] }), extra: 1 };
    delete (view as Partial<ViewSpec>).style;
    const r = ok(workspace({ views: [view as ViewSpec], unknown: true } as Partial<Workspace>));
    expect(r.workspace.views[0]).not.toHaveProperty("extra");
    expect(r.workspace.views[0]?.style).toEqual({});
    expect(r.workspace).not.toHaveProperty("unknown");
  });

  it("keeps align and style valid like a load", () => {
    const events: ViewSpec = {
      ...specOf("events", { y: [enc("autonomy_manager_state.state")] }),
      align: { base: "vesc1_current", method: "previous", tolerance_s: null },
      style: { hidden: ["gone.field", "autonomy_manager_state.state"] },
    };
    const r = ok(workspace({ views: [events] }));
    expect(r.workspace.views[0]?.align).toBeNull();
    expect(r.workspace.views[0]?.style).toEqual({ hidden: ["autonomy_manager_state.state"] });
  });
});

describe("workspaceFileName", () => {
  it("replaces ':' and adds the extension", () => {
    expect(workspaceFileName("2026-11-29_10:00:00")).toBe("2026-11-29_10-00-00.rde-workspace.json");
  });
});

describe("importWorkspace on a large file", () => {
  it("checks repeated ids in linear time", () => {
    const n = 40_000;
    const base = specOf("timeseries", {});
    const views = Array.from({ length: n }, (_, i) => ({ ...base, id: `v${i}` }));
    const conditions = Array.from({ length: n }, (_, i) => condition(`c${i}`, `t${i}.x`));
    const started = performance.now();
    const r = ok(workspace({ views, conditions }));
    const ms = performance.now() - started;
    expect(r.workspace.views).toHaveLength(n);
    expect(r.missingEntries).toHaveLength(n);
    expect(ms).toBeLessThan(3000);
  });
});

describe("importWorkspace ns times (final review m3)", () => {
  // small times, so a fraction of a ns is representable
  const small = { ...testSchema, start_ns: 1000, end_ns: 2000 };
  const read = (ws: unknown) => {
    const r = importWorkspace(text(ws), small, KEY);
    if (!r.ok) throw new Error(`import failed: ${r.error}`);
    return r;
  };

  it("drops a view whose pinned time or time bin is not whole ns and says so", () => {
    const good = specOf("timeseries", { y: [enc("vesc1_current.data")] });
    const x = { ...enc("@time"), bin: { time_ns: 1.5 } };
    const r = read(
      workspace({
        views: [
          good,
          {
            ...good,
            id: "pinned",
            title: "Pinned",
            time: { scope: "pinned", t0_ns: 1000.5, t1_ns: 1500 },
          },
          { ...specOf("timeseries", { x, y: [enc("vesc1_current.data")] }), title: "Binned" },
        ],
      }),
    );
    expect(r.workspace.views.map((v) => v.id)).toEqual([good.id]);
    expect(r.dropped.join("\n")).toMatch(/Pinned/);
    expect(r.dropped.join("\n")).toMatch(/Binned/);
  });

  it("drops a window or playhead that is not whole ns and says so", () => {
    const r = read(workspace({ window: { t0_ns: 1000, t1_ns: 1500.25 }, playhead_ns: 1200.5 }));
    expect(r.workspace.window).toBeNull();
    expect(r.workspace.playhead_ns).toBeNull();
    expect(r.dropped).toEqual([
      "The time window: its times are not whole nanoseconds",
      "The playhead: its time is not whole nanoseconds",
    ]);
  });

  it("refuses times beyond the server's 64 bit range", () => {
    const r = read(workspace({ playhead_ns: 2 ** 64 }));
    expect(r.workspace.playhead_ns).toBeNull();
    expect(r.dropped).toEqual(["The playhead: its time is not whole nanoseconds"]);
  });

  it("keeps whole ns of a real session", () => {
    const r = ok(workspace({ window: { t0_ns: S0, t1_ns: at(60) }, playhead_ns: at(30) }));
    expect(r.workspace.window).toEqual({ t0_ns: S0, t1_ns: at(60) });
    expect(r.workspace.playhead_ns).toBe(at(30));
    expect(r.dropped).toEqual([]);
  });
});
