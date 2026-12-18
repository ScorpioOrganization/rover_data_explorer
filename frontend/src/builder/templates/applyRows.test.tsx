import { act, render, waitFor } from "@testing-library/react";
import type { DockviewApi } from "dockview-react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DockingArea } from "../../app/workspace/DockingArea";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { emptyViewSpec } from "../../model/viewSpec";
import { applyRows } from "./applyRows";

const initial = {
  session: useSessionStore.getState(),
  workspace: useWorkspaceStore.getState(),
};
class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  useSessionStore.setState(initial.session, true);
  useWorkspaceStore.setState(initial.workspace, true);
});

/** Loads the layout of `rows` into a real docking area and returns its api. */
async function dock(rows: string[][]): Promise<DockviewApi> {
  const ids = rows.flat();
  const views = Object.fromEntries(ids.map((id) => [id, { ...emptyViewSpec(), id, title: id }]));
  const titles = Object.fromEntries(ids.map((id) => [id, `T ${id}`]));
  useWorkspaceStore.setState({
    views,
    viewOrder: Object.keys(views),
    layout: applyRows(rows, titles),
  });
  let api: DockviewApi | null = null;
  render(
    <DockingArea
      onReady={(a) => {
        api = a;
      }}
    />,
  );
  await waitFor(() => expect(api).not.toBeNull());
  const ready = api as unknown as DockviewApi;
  act(() => ready.layout(1000, 900, true));
  return ready;
}

/** Width and height of the group of a view. */
function size(api: DockviewApi, id: string) {
  const group = api.getPanel(id)?.group;
  return { width: group?.width ?? 0, height: group?.height ?? 0 };
}

describe("applyRows", () => {
  it("puts views of a row side by side and rows below each other", async () => {
    const api = await dock([["a"], ["b", "c"], ["d"]]);
    expect(api.panels.map((p) => p.id).sort()).toEqual(["a", "b", "c", "d"]);
    // every view has a group of its own: nothing hides behind a tab
    expect(api.groups).toHaveLength(4);
    expect(size(api, "a").width).toBeGreaterThan(950);
    expect(size(api, "d").width).toBeGreaterThan(950);
    for (const id of ["b", "c"]) {
      expect(Math.abs(size(api, id).width - 500)).toBeLessThan(20);
    }
    for (const id of ["a", "b", "c", "d"]) {
      expect(Math.abs(size(api, id).height - 300)).toBeLessThan(20);
    }
  });

  it("lays out one row and one view", async () => {
    const api = await dock([["a", "b"]]);
    expect(Math.abs(size(api, "a").width - 500)).toBeLessThan(20);
    expect(size(api, "a").height).toBeGreaterThan(850);
  });

  it("lays out a single view", async () => {
    const api = await dock([["a"]]);
    expect(api.groups).toHaveLength(1);
    expect(size(api, "a").width).toBeGreaterThan(950);
  });

  it("gives null without views", () => {
    expect(applyRows([], {})).toBeNull();
    expect(applyRows([[]], {})).toBeNull();
  });
});
