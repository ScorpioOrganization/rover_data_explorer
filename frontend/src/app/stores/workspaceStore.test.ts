import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import type { Condition } from "../../model/generated/Condition";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { Workspace } from "../../model/generated/Workspace";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { S0, at } from "../../test/fixtures/schema";
import { enc, openTestSession, specOf } from "../../test/viewTypes";
import { eventsType } from "../../views/events";
import { registerView } from "../../views/registry";
import { timeSeriesType } from "../../views/timeseries";
import { useSessionStore } from "./sessionStore";
import { useTimeStore } from "./timeStore";
import { useWorkspaceStore } from "./workspaceStore";

registerView(timeSeriesType);
registerView(eventsType);

const initialWs = useWorkspaceStore.getState();
const initialTime = useTimeStore.getState();
const session = { t0_ns: S0, t1_ns: at(600) };

beforeEach(() => {
  openTestSession();
  useWorkspaceStore.setState(initialWs, true);
  useTimeStore.setState(initialTime, true);
  useTimeStore.getState().init(session);
});

const ws = () => useWorkspaceStore.getState();

function condition(id: string): Condition {
  return {
    id,
    expr: { type: "compare", field: "autonomy_manager_state.state", op: "==", value: "HALT" },
    min_duration_s: 5,
    mode: "highlight",
    enabled: true,
  };
}

describe("workspaceStore", () => {
  it("adds, updates and removes views", () => {
    const spec = emptyViewSpec();
    const id = ws().addView(spec);
    expect(id).toBe(spec.id);
    ws().updateView(id, (s) => ({ ...s, title: "Currents" }));
    expect(ws().views[id]?.title).toBe("Currents");
    ws().selectView(id);
    ws().removeView(id);
    expect(ws().views[id]).toBeUndefined();
    expect(ws().selectedViewId).toBeNull();
  });

  it("duplicateView gives a new id and the copy suffix", () => {
    const id = ws().addView({
      ...addFieldToSpec(emptyViewSpec(), "vesc1_current.data"),
      title: "Currents",
    });
    const copy = ws().duplicateView(id);
    expect(copy).not.toBe(id);
    expect(ws().views[copy]?.id).toBe(copy);
    expect(ws().views[copy]?.title).toBe("Currents (copy)");
    expect(ws().views[copy]?.encodings).toEqual(ws().views[id]?.encodings);
    // a deep copy: changing the copy leaves the original alone
    ws().views[copy]!.encodings.y.push(ws().views[copy]!.encodings.y[0]!);
    expect(ws().views[id]?.encodings.y).toHaveLength(1);
    // an empty title stays empty
    const untitled = ws().addView(emptyViewSpec());
    const untitledCopy = ws().duplicateView(untitled);
    expect(ws().views[untitledCopy]?.title).toBe("");
    expect(Object.keys(ws().views)).toEqual([id, copy, untitled, untitledCopy]);
  });

  it("resetView keeps the id and takes the defaults", () => {
    const id = ws().addView(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    const defaults = emptyViewSpec("table");
    ws().resetView(id, defaults);
    expect(ws().views[id]).toEqual({ ...defaults, id });
  });

  it("addFieldToSelected creates a view when none is selected", () => {
    ws().addFieldToSelected("vesc1_current.data");
    const id = ws().selectedViewId;
    expect(id).not.toBeNull();
    expect(Object.keys(ws().views)).toEqual([id]);
    ws().addFieldToSelected("vesc1_temperature.data");
    ws().addFieldToSelected("@time");
    const spec = ws().views[id!]!;
    expect(spec.kind).toBe("timeseries");
    expect(spec.encodings.y.map((e) => e.field)).toEqual([
      "vesc1_current.data",
      "vesc1_temperature.data",
    ]);
    expect(spec.encodings.x?.field).toBe("@time");
  });

  it("addFieldToSelected adds element [0] of a list of numbers", () => {
    expect(ws().addFieldToSelected("joint_states.position")).toBe(true);
    const id = ws().selectedViewId!;
    expect(ws().views[id]?.encodings.y.map((e) => e.field)).toEqual(["joint_states.position[0]"]);
  });

  it("addFieldToSelected refuses what the shelf does not take and says why", () => {
    const notNumeric = i18n.t("timeseries.refuse.notNumeric");
    // no view is created for a refused field
    expect(ws().addFieldToSelected("joint_states.name")).toBe(notNumeric);
    expect(ws().views).toEqual({});
    expect(ws().selectedViewId).toBeNull();
    expect(ws().dirty).toBe(false);
    // a selected view stays as it is
    expect(ws().addFieldToSelected("vesc1_current.data")).toBe(true);
    const views = ws().views;
    expect(ws().addFieldToSelected("joint_states.name")).toBe(notNumeric);
    expect(ws().views).toBe(views);
  });

  it("addFieldToSelected refuses everything without an open session", () => {
    useSessionStore.setState({ key: null, schema: null, ctx: null });
    expect(ws().addFieldToSelected("vesc1_current.data")).toBe(i18n.t("datatree.noSession"));
    expect(ws().views).toEqual({});
  });

  it("load keeps the align of every view on the view's topics", () => {
    const align = (base: string) => ({ base, method: "previous" as const, tolerance_s: null });
    const two = specOf("timeseries", {
      y: [enc("vesc1_current.data"), enc("vesc1_temperature.data")],
    });
    const views: ViewSpec[] = [
      // a base among the view's topics stays
      { ...two, id: "ok", align: align("vesc1_temperature") },
      // a base of another topic becomes the default base
      { ...two, id: "foreign", align: align("robot_pose") },
      // one topic: nothing to pair
      {
        ...specOf("timeseries", { y: [enc("vesc1_current.data")] }),
        id: "one",
        align: align("vesc1_current"),
      },
    ];
    ws().load({ ...ws().toWorkspace("k"), views });
    expect(ws().views.ok?.align?.base).toBe("vesc1_temperature");
    expect(ws().views.foreign?.align).toEqual(align("vesc1_current"));
    expect(ws().views.one?.align).toBeNull();
    expect(ws().dirty).toBe(false);
  });

  it("keeps views in insertion order with ids 10, 2, 1", () => {
    for (const id of ["10", "2", "1"]) ws().addView({ ...emptyViewSpec(), id });
    expect(
      ws()
        .toWorkspace("k")
        .views.map((v) => v.id),
    ).toEqual(["10", "2", "1"]);
    ws().removeView("2");
    ws().addView({ ...emptyViewSpec(), id: "0" });
    expect(
      ws()
        .toWorkspace("k")
        .views.map((v) => v.id),
    ).toEqual(["10", "1", "0"]);
  });

  it("toWorkspace keeps a view missing in viewOrder, at the end", () => {
    ws().addView({ ...emptyViewSpec(), id: "b" });
    useWorkspaceStore.setState({ views: { ...ws().views, a: { ...emptyViewSpec(), id: "a" } } });
    expect(
      ws()
        .toWorkspace("k")
        .views.map((v) => v.id),
    ).toEqual(["b", "a"]);
  });

  it("load keeps the order of the saved views", () => {
    const views = ["10", "2", "1"].map((id) => ({ ...emptyViewSpec(), id }));
    ws().load({ ...ws().toWorkspace("k"), views });
    expect(
      ws()
        .toWorkspace("k")
        .views.map((v) => v.id),
    ).toEqual(["10", "2", "1"]);
  });

  it("updateView with an equal spec does not mark dirty", () => {
    const id = ws().addView(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    ws().markSaved();
    const before = ws().views[id];
    ws().updateView(id, (s) => structuredClone(s));
    expect(ws().dirty).toBe(false);
    expect(ws().views[id]).toBe(before);
    ws().updateView(id, (s) => ({ ...s, title: "x" }));
    expect(ws().dirty).toBe(true);
  });

  it("duplicateView gives the copy's filters new ids", () => {
    const id = ws().addView({ ...emptyViewSpec(), filters: [condition("f1")] });
    const copy = ws().duplicateView(id);
    expect(ws().views[copy]?.filters.map((c) => c.id)).not.toContain("f1");
    expect(ws().views[id]?.filters.map((c) => c.id)).toEqual(["f1"]);
  });

  it("load runs keepStyleValid of the view's type", () => {
    const spec = addFieldToSpec(emptyViewSpec("events"), "estop.data", "y");
    const views: ViewSpec[] = [
      { ...spec, id: "e", style: { hidden: ["estop.data", "errors_counter.data"] } },
    ];
    ws().load({ ...ws().toWorkspace("k"), views });
    expect(ws().views.e?.style).toEqual({ hidden: ["estop.data"] });
    expect(ws().dirty).toBe(false);
  });

  it("adds, updates and removes conditions", () => {
    ws().addCondition(condition("c1"));
    ws().addCondition(condition("c2"));
    ws().updateCondition("c1", (c) => ({ ...c, enabled: false }));
    expect(ws().conditions.map((c) => [c.id, c.enabled])).toEqual([
      ["c1", false],
      ["c2", true],
    ]);
    ws().removeCondition("c2");
    expect(ws().conditions.map((c) => c.id)).toEqual(["c1"]);
  });

  it("toWorkspace and load round trip", () => {
    const a = ws().addView({
      ...addFieldToSpec(emptyViewSpec(), "vesc1_current.data"),
      title: "A",
    });
    const b = ws().addView(emptyViewSpec("table"));
    ws().addCondition(condition("c1"));
    ws().setLayout({ grid: { root: [a, b] } });
    useTimeStore.getState().setWindow({ t0_ns: at(60), t1_ns: at(120) });
    useTimeStore.getState().setPlayhead(at(90));
    const saved = ws().toWorkspace("key-1");
    expect(saved).toMatchObject({
      workspace_version: 1,
      name: "default",
      session_key: "key-1",
      layout: { grid: { root: [a, b] } },
      conditions: [condition("c1")],
      window: useTimeStore.getState().window,
      playhead_ns: useTimeStore.getState().playheadNs,
    });
    expect(saved.views.map((v) => v.id)).toEqual([a, b]);

    useWorkspaceStore.setState(initialWs, true);
    useTimeStore.getState().init(session);
    const copy: Workspace = JSON.parse(JSON.stringify(saved));
    ws().load(copy);
    expect(ws().toWorkspace("key-1")).toEqual(saved);
    expect(ws().selectedViewId).toBeNull();
    expect(useTimeStore.getState().window).toEqual(saved.window);
    expect(useTimeStore.getState().playheadNs).toBe(saved.playhead_ns);
  });

  it("load rejects other workspace and view versions", () => {
    const saved = ws().toWorkspace("k");
    expect(() => ws().load({ ...saved, workspace_version: 2 })).toThrow(
      expect.objectContaining({ code: "unsupported_version" }),
    );
    const view = { ...emptyViewSpec(), spec_version: 2 };
    expect(() => ws().load({ ...saved, views: [view] })).toThrow(
      expect.objectContaining({ code: "unsupported_version" }),
    );
  });

  it("marks dirty on every change and clears on markSaved", () => {
    expect(ws().dirty).toBe(false);
    const changes: (() => void)[] = [
      () => ws().addView(emptyViewSpec()),
      () => ws().updateView(Object.keys(ws().views)[0]!, (s) => ({ ...s, title: "x" })),
      () => ws().duplicateView(Object.keys(ws().views)[0]!),
      () => ws().resetView(Object.keys(ws().views)[0]!, emptyViewSpec()),
      () => ws().removeView(Object.keys(ws().views)[1]!),
      () => ws().setLayout({}),
      () => ws().addFieldToSelected("vesc1_current.data"),
      () => ws().addCondition(condition("c1")),
      () => ws().updateCondition("c1", (c) => ({ ...c, enabled: false })),
      () => ws().removeCondition("c1"),
    ];
    for (const change of changes) {
      change();
      expect(ws().dirty, change.toString()).toBe(true);
      ws().markSaved();
      expect(ws().dirty).toBe(false);
    }
    // selection is not saved, so it does not make the workspace dirty
    ws().selectView(null);
    expect(ws().dirty).toBe(false);
    ws().addView(emptyViewSpec());
    ws().load(ws().toWorkspace("k"));
    expect(ws().dirty).toBe(false);
  });
});

describe("ids on a page that is not a secure context", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("duplicateView works without crypto.randomUUID (http to a host other than localhost)", () => {
    const id = ws().addView(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: real.getRandomValues.bind(real) });
    const copy = ws().duplicateView(id);
    expect(copy).toMatch(/^[0-9a-f-]{36}$/);
    expect(copy).not.toBe(id);
  });
});
