import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIELD_MIME } from "../../datatree/drag";
import { createQueryClient } from "../../data/queryClient";
import type { QueryRequest } from "../../model/generated/QueryRequest";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { arrowResponse, arrowTable, f64, i64, utf8 } from "../../test/arrow";
import { mockFetch } from "../../test/fetchMock";
import { S0, at, testSchema } from "../../test/fixtures/schema";
import { barType } from "../../views/bar";
import { eventsType } from "../../views/events";
import { dataExporters } from "../../views/exporters";
import { registerView } from "../../views/registry";
import { timeSeriesType } from "../../views/timeseries";
import type { RendererProps, ViewType } from "../../views/types";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { ViewFrame } from "./ViewFrame";

const KEY = testSchema.session_key;

function TestRenderer(p: RendererProps<ViewSpec>) {
  return <div data-testid="renderer" data-y={p.spec.encodings.y.map((e) => e.field).join(",")} />;
}

const defaults = { ...emptyViewSpec(), title: "fresh" };
const testType: ViewType = {
  kind: "timeseries",
  label: "test.timeSeriesLabel",
  icon: "line",
  help: "view.timeseries",
  defaults: () => defaults,
  accepts: () => true,
  marks: [],
  // the real shelves: a drop asks them whether they take the field
  shelves: timeSeriesType.shelves,
  Inspector: () => null,
  Renderer: TestRenderer,
  exporters: dataExporters(),
};
registerView(testType);

const QUERY = `POST /api/v1/sessions/${KEY}/query`;
const oneRow = () =>
  arrowTable(
    { series: utf8(["vesc1_current.data"]), t_ns: i64([S0]), v: f64([1]) },
    { "rde.kind": "timeseries", "rde.rows_in_window": "1" },
  );

/** The size every element reports. */
function bodySize(width: number, height: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(height);
}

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
  // jsdom has no layout; a frame without a size asks the server for nothing
  bodySize(640, 300);
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useSessionStore.setState({ key: KEY, schema: testSchema, ctx: makeSchemaContext(testSchema) });
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) }, { t0_ns: at(100), t1_ns: at(200) });
});

const ws = () => useWorkspaceStore.getState();

function show(spec: ViewSpec) {
  const id = ws().addView(spec);
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ViewFrame viewId={id} />
    </QueryClientProvider>,
  );
  return id;
}

function menuItem(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "View menu" }));
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name }));
}

describe("ViewFrame", () => {
  it("menu duplicates, resets, pins and closes", () => {
    mockFetch({});
    const spec = addFieldToSpec(emptyViewSpec(), "vesc1_current.data");
    const id = show(spec);

    menuItem("Duplicate");
    expect(Object.keys(ws().views)).toHaveLength(2);
    // the copy is the selected view, the menu click does not select the original again
    const copy = Object.keys(ws().views).find((v) => v !== id);
    expect(ws().selectedViewId).toBe(copy);

    menuItem("Pin time window");
    expect(ws().views[id]?.time).toEqual({ scope: "pinned", t0_ns: at(100), t1_ns: at(200) });
    expect(screen.getByRole("img", { name: "Pinned time window" })).toBeInTheDocument();
    menuItem("Unpin time window");
    expect(ws().views[id]?.time).toEqual({ scope: "global" });
    expect(screen.queryByRole("img", { name: "Pinned time window" })).toBeNull();

    // Export opens the exporters of the type
    fireEvent.click(screen.getByRole("button", { name: "View menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Export" }));
    expect(screen.getByRole("menuitem", { name: "CSV data" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "JSON data" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    menuItem("Reset");
    expect(ws().views[id]).toEqual({ ...defaults, id });

    menuItem("Close");
    expect(ws().views[id]).toBeUndefined();
    // the click of the menu item must not select the closed view again
    expect(ws().selectedViewId).toBeNull();
  });

  it("dropping a field adds it to y", () => {
    mockFetch({});
    const id = show(emptyViewSpec());
    const body = screen.getByTestId(`view-${id}`);
    const payload = JSON.stringify({ field: "vesc1_temperature.data" });
    const dataTransfer = {
      types: [FIELD_MIME],
      getData: (t: string) => (t === FIELD_MIME ? payload : ""),
      dropEffect: "none",
    };
    const over = fireEvent.dragOver(body, { dataTransfer });
    expect(over).toBe(false); // preventDefault: the body accepts the drag
    fireEvent.drop(body, { dataTransfer });
    expect(ws().views[id]?.encodings.y.map((e) => e.field)).toEqual(["vesc1_temperature.data"]);
    expect(ws().selectedViewId).toBe(id);
    // something that is not a field reference changes nothing
    const bad = { ...dataTransfer, getData: () => JSON.stringify({ field: "no dot" }) };
    fireEvent.drop(body, { dataTransfer: bad });
    expect(ws().views[id]?.encodings.y).toHaveLength(1);
  });

  it("a dropped list of numbers adds element [0], a field Y does not take is refused", () => {
    mockFetch({});
    document.querySelector(".rde-toasts")?.remove();
    const id = show(emptyViewSpec());
    const body = screen.getByTestId(`view-${id}`);
    const dropField = (field: string) => {
      const payload = JSON.stringify({ field });
      const dataTransfer = {
        types: [FIELD_MIME],
        getData: (t: string) => (t === FIELD_MIME ? payload : ""),
        dropEffect: "none",
      };
      fireEvent.dragOver(body, { dataTransfer });
      fireEvent.drop(body, { dataTransfer });
    };
    dropField("joint_states.position");
    expect(ws().views[id]?.encodings.y.map((e) => e.field)).toEqual(["joint_states.position[0]"]);
    const before = ws().views[id];
    dropField("joint_states.name");
    expect(ws().views[id]).toBe(before);
    expect(
      screen.getByText("A time series draws numbers, enums and true or false fields."),
    ).toBeInTheDocument();
  });

  it("shows the default title from y fields", () => {
    mockFetch({});
    const spec = addFieldToSpec(
      addFieldToSpec(emptyViewSpec(), "vesc1_current.data"),
      "vesc1_temperature.data",
    );
    const id = show(spec);
    const title = screen.getByText("vesc1_current.data, vesc1_temperature.data");
    // double click renames; Enter keeps the new title
    fireEvent.doubleClick(title);
    const input = screen.getByRole("textbox", { name: "View title" });
    fireEvent.change(input, { target: { value: "Drive current" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(ws().views[id]?.title).toBe("Drive current");
    expect(screen.getByText("Drive current")).toBeInTheDocument();
    // Escape keeps the old one
    fireEvent.doubleClick(screen.getByText("Drive current"));
    fireEvent.change(screen.getByRole("textbox", { name: "View title" }), {
      target: { value: "other" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "View title" }), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "View title" })).toBeNull();
    expect(ws().views[id]?.title).toBe("Drive current");
  });

  it("without y fields the title is the type label", () => {
    mockFetch({});
    show(emptyViewSpec());
    expect(screen.getByText("test.timeSeriesLabel")).toBeInTheDocument();
  });

  it("one view open sends one POST /query", async () => {
    const { calls } = mockFetch({ [QUERY]: () => arrowResponse(oneRow()) });
    show(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(calls).toHaveLength(1);
    expect((calls[0]?.body as QueryRequest).pixel_width).toBe(650);
  });

  it("a view without a measured size is not queried", async () => {
    bodySize(0, 0);
    const { calls } = mockFetch({ [QUERY]: () => arrowResponse(oneRow()) });
    show(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(calls).toHaveLength(0);
  });

  it("exporters are disabled when every lane is hidden", () => {
    mockFetch({});
    registerView(eventsType);
    const spec = addFieldToSpec(emptyViewSpec("events"), "autonomy_manager_state.state", "y");
    show({ ...spec, style: { hidden: ["autonomy_manager_state.state"] } });
    fireEvent.click(screen.getByRole("button", { name: "View menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Export" }));
    for (const name of [/CSV data/, /JSON data/, /PNG image/, /SVG image/]) {
      const item = screen.getByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveTextContent("Nothing to export");
    }
  });

  it("shows the condition failed marker when the result lists failed conditions", async () => {
    const answer = (failed: string) =>
      arrowTable(
        { series: utf8(["vesc1_current.data"]), t_ns: i64([S0]), v: f64([1]) },
        { "rde.kind": "timeseries", "rde.rows_in_window": "1", "rde.failed_conditions": failed },
      );
    let table = answer('["c1","c2"]');
    mockFetch({ [`POST /api/v1/sessions/${KEY}/query`]: () => arrowResponse(table) });
    const id = show(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    const marker = await screen.findByText("2 conditions failed");
    expect(marker.closest("[data-conditions-failed]")).toHaveAttribute(
      "data-conditions-failed",
      "2",
    );
    table = answer("[]");
    act(() => ws().updateView(id, (s) => addFieldToSpec(s, "vesc1_temperature.data")));
    await waitFor(() => expect(document.querySelector("[data-conditions-failed]")).toBeNull());
  });

  it("a view that asks other encodings than its own shows the marker of that query", async () => {
    const table = arrowTable(
      { series: utf8(["a"]), t_ns: i64([S0]), v: f64([1]) },
      { "rde.kind": "bar", "rde.rows_in_window": "1", "rde.failed_conditions": '["c1"]' },
    );
    const { calls } = mockFetch({
      [`POST /api/v1/sessions/${KEY}/query`]: () => arrowResponse(table),
    });
    registerView({ ...barType, Renderer: TestRenderer });
    const enc = (field: string) => ({
      field,
      aggregate: null,
      bin: null,
      time_format: null,
      use_stamp: false,
    });
    const bar = emptyViewSpec("bar");
    const y = [enc("vesc1_current.data"), enc("vesc1_temperature.data")];
    const id = show({
      ...bar,
      encodings: {
        ...bar.encodings,
        x: enc("@time"),
        y,
        split: enc("autonomy_manager_state.state"),
      },
    });
    expect(await screen.findByText("1 condition failed")).toBeInTheDocument();
    // the server refuses several Y with a Split, so that query is never sent
    const views = calls.map((c) => (c.body as QueryRequest).view);
    expect(views.map((v) => v.encodings.split)).toEqual([null]);
    // without X the view asks for nothing, and the old marker goes
    act(() => ws().updateView(id, (s) => ({ ...s, encodings: { ...s.encodings, x: null } })));
    await waitFor(() => expect(document.querySelector("[data-conditions-failed]")).toBeNull());
  });

  it("click selects the view and the body carries kind and row counts", async () => {
    const table = arrowTable(
      { series: utf8(["vesc1_current.data"]), t_ns: i64([S0]), v: f64([1]) },
      {
        "rde.kind": "timeseries",
        "rde.rows_in_window": "1200",
        "rde.rows_after_conditions": "300",
      },
    );
    mockFetch({ [`POST /api/v1/sessions/${KEY}/query`]: () => arrowResponse(table) });
    const id = show(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    const body = screen.getByTestId(`view-${id}`);
    expect(body).toHaveAttribute("data-kind", "timeseries");
    expect(body).not.toHaveAttribute("data-rows-in-window");
    expect(within(body).getByTestId("renderer")).toHaveAttribute("data-y", "vesc1_current.data");
    fireEvent.click(body);
    expect(ws().selectedViewId).toBe(id);
    await waitFor(() => expect(body).toHaveAttribute("data-rows-in-window", "1200"));
    expect(body).toHaveAttribute("data-rows-after-conditions", "300");
  });
});
