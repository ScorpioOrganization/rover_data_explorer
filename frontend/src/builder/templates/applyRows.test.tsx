import { act, render, screen, waitFor } from "@testing-library/react";
import type { DockviewApi } from "dockview-react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DockingArea } from "../../app/workspace/DockingArea";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import type { ViewKind } from "../../model/generated/ViewKind";
import { emptyViewSpec } from "../../model/viewSpec";
import "../../app/plugins";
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
async function dock(
  rows: string[][],
  tabs: Record<string, string> = {},
  kind: ViewKind = "timeseries",
): Promise<DockviewApi> {
  const ids = rows.flat();
  const views = Object.fromEntries(
    ids.map((id) => [id, { ...emptyViewSpec(kind), id, title: id }]),
  );
  const titles = Object.fromEntries(ids.map((id) => [id, `T ${id}`]));
  useWorkspaceStore.setState({
    views,
    viewOrder: Object.keys(views),
    layout: applyRows(rows, titles, tabs),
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

type GridLeaf = { type: "leaf"; data: { views: string[] } };
type GridRow = GridLeaf | { type: "branch"; data: GridLeaf[] };

/** The leaves of a row: a row of one view is its leaf. */
const leaves = (row: GridRow): GridLeaf[] => (row.type === "leaf" ? [row] : row.data);

/** The view ids of each group in the layout of `rows`, row by row. */
function groupsOf(rows: string[][], tabs: Record<string, string>, perRow?: number): string[][] {
  const root = applyRows(rows, {}, tabs, perRow)?.grid.root as unknown as {
    data: GridRow[];
  };
  return root.data.flatMap((row) => leaves(row).map((leaf) => leaf.data.views));
}

describe("applyRows", () => {
  it("puts views of a row side by side and rows below each other", async () => {
    const api = await dock([["a"], ["b", "c"], ["d"]]);
    // three rows at their minimum height need more than the 900 of dock()
    act(() => api.layout(1000, 1200, true));
    expect(api.panels.map((p) => p.id).sort()).toEqual(["a", "b", "c", "d"]);
    // every view has a group of its own: nothing hides behind a tab
    expect(api.groups).toHaveLength(4);
    expect(size(api, "a").width).toBeGreaterThan(950);
    expect(size(api, "d").width).toBeGreaterThan(950);
    for (const id of ["b", "c"]) {
      expect(Math.abs(size(api, id).width - 500)).toBeLessThan(20);
    }
    for (const id of ["a", "b", "c", "d"]) {
      expect(Math.abs(size(api, id).height - 400)).toBeLessThan(20);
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

  it("puts a tab view behind the view it names", async () => {
    const api = await dock([["a", "b"], ["c"]], { b: "a" });
    expect(api.groups).toHaveLength(2);
    expect(api.getPanel("b")?.group).toBe(api.getPanel("a")?.group);
    expect(api.getPanel("a")?.group.activePanel?.id).toBe("a");
    expect(Math.abs(size(api, "a").width - 1000)).toBeLessThan(20);
  });

  it("gives a tab view whose host is not there a place of its own", async () => {
    const api = await dock([["b", "c"]], { b: "a" });
    expect(api.groups).toHaveLength(2);
  });

  // of the layout itself: the docking area adds a view that a layout leaves out, which would hide it
  it("gives a view that names itself a place of its own", () => {
    expect(groupsOf([["a", "b"]], { a: "a" })).toEqual([["a"], ["b"]]);
  });

  it("does not put a tab behind a view that is a tab itself", () => {
    expect(groupsOf([["a", "b", "c"]], { b: "a", c: "b" })).toEqual([["a", "b"], ["c"]]);
  });

  it("gives views that name each other places of their own", () => {
    expect(groupsOf([["a", "b"]], { a: "b", b: "a" })).toEqual([["a"], ["b"]]);
  });

  it("draws a 3D view behind a tab only once the tab is shown", async () => {
    const api = await dock([["a", "b"]], { b: "a" }, "scene3d");
    expect(screen.queryByTestId("view-a")).not.toBeNull();
    expect(screen.queryByTestId("view-b")).toBeNull();
    act(() => api.getPanel("b")?.api.setActive());
    await waitFor(() => expect(screen.queryByTestId("view-b")).not.toBeNull());
  });

  it("wraps a row that has more views than fit side by side", () => {
    expect(groupsOf([["a", "b", "c"], ["d"]], {}, 2)).toEqual([["a"], ["b"], ["c"], ["d"]]);
    const root = applyRows([["a", "b", "c"], ["d"]], {}, {}, 2)?.grid.root as unknown as {
      data: GridRow[];
    };
    expect(root.data.map((row) => leaves(row).length)).toEqual([2, 1, 1]);
  });

  it("does not count a tab view as one of a row", () => {
    const root = applyRows([["a", "b", "c"]], {}, { b: "a" }, 2)?.grid.root as unknown as {
      data: GridRow[];
    };
    expect(root.data.map((row) => leaves(row).length)).toEqual([2]);
  });

  it("gives null without views", () => {
    expect(applyRows([], {})).toBeNull();
    expect(applyRows([[]], {})).toBeNull();
  });
});
