import { beforeEach, describe, expect, it } from "vitest";
import type { Condition } from "../../model/generated/Condition";
import type { Workspace } from "../../model/generated/Workspace";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { S0, at } from "../../test/fixtures/schema";
import { useTimeStore } from "./timeStore";
import { useWorkspaceStore } from "./workspaceStore";

const initialWs = useWorkspaceStore.getState();
const initialTime = useTimeStore.getState();
const session = { t0_ns: S0, t1_ns: at(600) };

beforeEach(() => {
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
