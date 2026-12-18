import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { DockviewApi } from "dockview-react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../data/queryClient";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { Workspace } from "../../model/generated/Workspace";
import { makeSchemaContext } from "../../model/schemaContext";
import { emptyViewSpec } from "../../model/viewSpec";
import { mockFetch } from "../../test/fetchMock";
import { S0, at, testSchema } from "../../test/fixtures/schema";
import { registerView } from "../../views/registry";
import type { ViewType } from "../../views/types";
import { useMenuItems } from "../menus";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { useLoadState } from "../persistence/loadState";
import { DockingArea } from "./DockingArea";
import { registerNewViewItems } from "./newView";

const KEY = testSchema.session_key;

registerView({
  kind: "timeseries",
  label: "test.timeSeriesLabel",
  icon: "line",
  help: "view.timeseries",
  defaults: () => emptyViewSpec(),
  accepts: () => true,
  marks: [],
  shelves: [],
  Inspector: () => null,
  Renderer: () => null,
  exporters: [],
} satisfies ViewType);

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  mockFetch({});
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useSessionStore.setState({ key: KEY, schema: testSchema, ctx: makeSchemaContext(testSchema) });
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) });
  useLoadState.setState({ settledKey: KEY });
});

const ws = () => useWorkspaceStore.getState();

function view(title: string): ViewSpec {
  return { ...emptyViewSpec(), title };
}

function show(onReady?: (api: DockviewApi) => void) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <DockingArea onReady={onReady} />
    </QueryClientProvider>,
  );
}

/** Lets pending layout events run. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));

/** Shows the docking area with views A and B side by side, saved; returns the api and the ids. */
async function savedAB() {
  let dock: DockviewApi | null = null;
  show((api) => {
    dock = api;
  });
  await waitFor(() => expect(dock).not.toBeNull());
  const api = dock as unknown as DockviewApi;
  act(() => api.layout(1000, 500));
  let a = "";
  let b = "";
  act(() => {
    a = ws().addView(view("A"));
  });
  act(() => {
    b = ws().addView(view("B"));
  });
  await layoutWith(2);
  await settle();
  act(() => ws().markSaved());
  return { api, a, b };
}

/** The ids of the view bodies in document order. */
function shownViews(): string[] {
  return [...document.querySelectorAll<HTMLElement>("[data-testid^='view-']")].map((el) =>
    (el.dataset.testid ?? "").slice("view-".length),
  );
}

/** The dockview tab with this title. */
function tab(title: string): HTMLElement {
  const tabs = [...document.querySelectorAll<HTMLElement>(".dv-tab")];
  const found = tabs.find((t) => t.textContent?.includes(title));
  if (!found) throw new Error(`no tab ${title}`);
  return found;
}

/** Waits until the layout in the store has `n` panels. */
async function layoutWith(n: number) {
  await waitFor(() => {
    const layout = ws().layout as { panels?: Record<string, unknown> } | null;
    expect(Object.keys(layout?.panels ?? {})).toHaveLength(n);
  });
}

describe("DockingArea", () => {
  it("adds a panel for every view and selects on activation", async () => {
    show();
    let a = "";
    let b = "";
    act(() => {
      a = ws().addView(view("A"));
    });
    act(() => {
      b = ws().addView(view("B"));
    });
    await waitFor(() => expect(shownViews()).toEqual([a, b]));
    // a new panel is active, so its view is selected
    expect(ws().selectedViewId).toBe(b);
    fireEvent.pointerDown(tab("A"));
    fireEvent.click(tab("A"));
    await waitFor(() => expect(ws().selectedViewId).toBe(a));
    await layoutWith(2);
  });

  it("closing a panel removes the view", async () => {
    show();
    let a = "";
    act(() => {
      a = ws().addView(view("A"));
      ws().addView(view("B"));
    });
    await waitFor(() => expect(shownViews()).toHaveLength(2));
    const close = tab("A").querySelector<HTMLElement>(".dv-default-tab-action");
    expect(close).not.toBeNull();
    fireEvent.pointerDown(close as HTMLElement);
    fireEvent.click(close as HTMLElement);
    await waitFor(() => expect(ws().views[a]).toBeUndefined());
    expect(shownViews()).toHaveLength(1);
    // and a view removed in the store loses its panel
    const [b] = Object.keys(ws().views);
    act(() => ws().removeView(b as string));
    await waitFor(() => expect(shownViews()).toEqual([]));
  });

  it("restores the saved layout on load", async () => {
    // A layout of A, C, B side by side: C was added while A was selected.
    const first = show();
    const a = view("A");
    const b = view("B");
    const c = view("C");
    act(() => {
      ws().addView(a);
    });
    act(() => {
      ws().addView(b);
    });
    act(() => ws().selectView(a.id));
    act(() => {
      ws().addView(c);
    });
    await waitFor(() => expect(shownViews()).toEqual([a.id, c.id, b.id]));
    await layoutWith(3);
    const saved: Workspace = ws().toWorkspace(KEY);
    first.unmount();
    // closing the docking area keeps the views
    expect(Object.keys(ws().views)).toHaveLength(3);

    useWorkspaceStore.setState(initial.workspace, true);
    show();
    // views listed A, B, C: without the layout they would be placed A, B, C
    act(() => ws().load({ ...saved, views: [a, b, c] }));
    await waitFor(() => expect(shownViews()).toEqual([a.id, c.id, b.id]));
    // loading a layout is not a change of the workspace
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(ws().dirty).toBe(false);
  });

  it("activating another view does not mark the workspace changed", async () => {
    const { a } = await savedAB();
    fireEvent.pointerDown(tab("A"));
    fireEvent.click(tab("A"));
    await waitFor(() => expect(ws().selectedViewId).toBe(a));
    await settle();
    expect(ws().dirty).toBe(false);
  });

  it("a resize of the area does not mark the workspace changed", async () => {
    const { api, a } = await savedAB();
    // dockview reports no layout change for a resize alone; the next one (here an activation)
    // serializes the new pixel sizes, which are the same proportions
    act(() => api.layout(2000, 1000));
    fireEvent.pointerDown(tab("A"));
    fireEvent.click(tab("A"));
    await waitFor(() => expect(ws().selectedViewId).toBe(a));
    await settle();
    expect(api.toJSON().grid.width).toBe(2000);
    expect(ws().dirty).toBe(false);
  });

  it("moving a panel marks the workspace changed and keeps the views", async () => {
    const { api, a, b } = await savedAB();
    const target = api.getPanel(a)?.group;
    expect(target).toBeDefined();
    act(() => api.getPanel(b)?.api.moveTo({ group: target!, position: "center" }));
    await waitFor(() => expect(ws().dirty).toBe(true));
    expect(api.groups).toHaveLength(1);
    expect(Object.keys(ws().views).sort()).toEqual([a, b].sort());
    const layout = ws().layout as { panels: Record<string, unknown> };
    expect(Object.keys(layout.panels).sort()).toEqual([a, b].sort());
  });

  it("selects the view of the active panel after a load", async () => {
    const { a, b } = await savedAB();
    // B is the active panel: after the load B is selected, not the first view A
    expect(ws().selectedViewId).toBe(b);
    const saved: Workspace = ws().toWorkspace(KEY);
    cleanup();
    useWorkspaceStore.setState(initial.workspace, true);
    show();
    act(() => ws().load(saved));
    await waitFor(() => expect(shownViews()).toEqual([a, b]));
    expect(ws().selectedViewId).toBe(b);
  });

  it("the docking area is disabled until the first load answers", () => {
    useLoadState.setState({ settledKey: null });
    const { container } = show();
    expect(screen.getByText("Loading the saved workspace...")).toBeInTheDocument();
    expect(screen.queryByText(/No views yet/)).toBeNull();
    expect(container.querySelector("[inert]")).not.toBeNull();
    act(() => useLoadState.setState({ settledKey: KEY }));
    expect(screen.queryByText("Loading the saved workspace...")).toBeNull();
    expect(screen.getByText(/No views yet/)).toBeInTheDocument();
    expect(container.querySelector("[inert]")).toBeNull();
  });

  it("shows the empty hint without views", async () => {
    show();
    expect(screen.getByText(/No views yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Empty view" }));
    const ids = Object.keys(ws().views);
    expect(ids).toHaveLength(1);
    expect(ws().selectedViewId).toBe(ids[0]);
    await waitFor(() => expect(shownViews()).toEqual(ids));
    expect(screen.queryByText(/No views yet/)).toBeNull();
  });
});

describe("new view menu", () => {
  it("starts with the empty view", () => {
    registerNewViewItems();
    const { result } = renderHook(() => useMenuItems("newView"));
    expect(result.current.map((i) => i.id)).toEqual(["empty"]);
    act(() => result.current[0]?.run());
    const ids = Object.keys(ws().views);
    expect(ids).toHaveLength(1);
    expect(ws().views[ids[0] as string]).toMatchObject({ kind: "timeseries", title: "" });
    expect(ws().selectedViewId).toBe(ids[0]);
  });
});
