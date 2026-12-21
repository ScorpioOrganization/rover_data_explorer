import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as echarts from "echarts/core";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { createQueryClient } from "../../data/queryClient";
import type { QueryRequest } from "../../model/generated/QueryRequest";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { arrowResponse } from "../../test/arrow";
import { apiErrorResponse, mockFetch } from "../../test/fetchMock";
import { S0, at } from "../../test/fixtures/schema";
import { NothingDrawnError, getViewHandle } from "../viewHandles";
import { GRID } from "./buildOption";
import { eventsCtx as ctx, eventsSchema, eventsTable, sampleRows } from "./fixtures";
import { EventsRenderer } from "./Renderer";

const KEY = eventsSchema.session_key;
const QUERY = `POST /api/v1/sessions/${KEY}/query`;
const session = { t0_ns: S0, t1_ns: at(600) };
const WIDTH = 800;
const HEIGHT = 400;
const FIELDS = ["autonomy_manager_state.state", "errors_counter.data", "warnings_counter.data"];

// jsdom has no canvas: a 2d context whose methods do nothing (as in common/echarts.test.tsx).
function fakeContext(): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop === "measureText") return (s: string) => ({ width: s.length * 6 });
      if (prop === "canvas") return document.createElement("canvas");
      if (prop in t) return t[prop];
      return () => undefined;
    },
    set(t, prop: string, value) {
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

beforeEach(() => {
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useSessionStore.setState({ key: KEY, schema: eventsSchema, ctx });
  useTimeStore.getState().init(session, { t0_ns: at(100), t1_ns: at(200) });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDTH);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(HEIGHT);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
    fakeContext()) as unknown as HTMLCanvasElement["getContext"]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function show(spec: ViewSpec, onChange = vi.fn<(next: ViewSpec) => void>()) {
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = render(
    <EventsRenderer spec={spec} ctx={ctx} width={WIDTH} height={HEIGHT} onChange={onChange} />,
    { wrapper },
  );
  return { ...view, onChange };
}

function specOf(fields: string[] = FIELDS): ViewSpec {
  let spec = emptyViewSpec("events");
  for (const f of fields) spec = addFieldToSpec(spec, f, "y");
  return spec;
}

/** The plot's left edge from the chart's option (it depends on the lane labels). */
function plotLeft(): number {
  const chart = echarts.getInstanceByDom(screen.getByTestId("events-chart"));
  const grid = (chart?.getOption().grid as { left?: number }[] | undefined)?.[0];
  return grid?.left ?? 0;
}

/** The pixel of a time and of the middle of lane `lane` of `lanes`, default window. */
function pointOf(ns: number, lane: number, lanes = FIELDS.length) {
  const left = plotLeft();
  const right = WIDTH - GRID.right;
  const x = left + ((ns - at(100)) / (at(200) - at(100))) * (right - left);
  const laneH = (HEIGHT - GRID.bottom - GRID.top) / lanes;
  return { clientX: x, clientY: GRID.top + (lane + 0.5) * laneH };
}

async function loaded(container: HTMLElement) {
  await waitFor(() => expect(container.querySelector("[data-rows]")).not.toBeNull());
  await waitFor(() => expect(plotLeft()).toBeGreaterThan(0));
}

describe("Renderer", () => {
  it("shows the empty state when no fields are on the shelves", () => {
    const { calls } = mockFetch({});
    show(emptyViewSpec("events"));
    expect(screen.getByText("Drag fields from the data tree onto X, Y, Color")).toBeInTheDocument();
    expect(screen.queryByTestId("events-plot")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("click on a band moves the playhead to its start", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(eventsTable(sampleRows)) });
    const { container } = show(specOf());
    await loaded(container);
    const plot = screen.getByTestId("events-plot");
    // inside HALT (130 s to 170 s)
    fireEvent.click(plot, pointOf(at(140), 0));
    expect(useTimeStore.getState().playheadNs).toBe(at(130));
    // a marker: the errors counter at 150 s, clicked a little beside it
    fireEvent.click(plot, pointOf(at(150.3), 1));
    expect(useTimeStore.getState().playheadNs).toBe(at(150));
    // empty space leaves the playhead
    fireEvent.click(plot, pointOf(at(110), 2));
    expect(useTimeStore.getState().playheadNs).toBe(at(150));
  });

  it("shows no data in window empty state", async () => {
    mockFetch({
      [QUERY]: () =>
        arrowResponse(
          eventsTable([], { "rde.rows_in_window": "0", "rde.rows_after_conditions": "0" }),
        ),
    });
    const { container } = show(specOf());
    await waitFor(() => expect(container.querySelector('[data-reason="no_data"]')).not.toBeNull());
    expect(screen.getByText("No data in this time window.")).toBeInTheDocument();
    expect(screen.queryByTestId("events-plot")).toBeNull();
  });

  it("draws a band that runs through the window without a sample in it", async () => {
    mockFetch({
      [QUERY]: () =>
        arrowResponse(
          eventsTable(
            [{ lane: "autonomy_manager_state.state", s0: 50, s1: 300, label: "IDLE", value: 0 }],
            { "rde.rows_in_window": "0", "rde.rows_after_conditions": "0" },
          ),
        ),
    });
    const { container } = show(specOf(["autonomy_manager_state.state"]));
    await waitFor(() => expect(container.querySelector("[data-rows]")).not.toBeNull());
    expect(container.querySelector("[data-reason]")).toBeNull();
    expect(screen.getByTestId("events-plot")).toBeInTheDocument();
  });

  it("says when marker lanes are truncated", async () => {
    mockFetch({
      [QUERY]: () =>
        arrowResponse(
          eventsTable(sampleRows, { "rde.truncated": "true", "rde.total_rows": "25000" }),
        ),
    });
    show(specOf());
    expect(await screen.findByRole("status")).toHaveTextContent(/5 of 25,000/);
  });

  it("shows the server error as translated text", async () => {
    mockFetch({ [QUERY]: () => apiErrorResponse(400, "unsupported") });
    const { container } = show(specOf());
    await waitFor(() => expect(container.querySelector('[data-reason="error"]')).not.toBeNull());
    expect(container.textContent).not.toContain("test unsupported");
    expect(
      screen.getByText("This combination of fields and settings is not supported yet."),
    ).toBeInTheDocument();
  });

  it("hover sets hoverNs and names the item under the pointer", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(eventsTable(sampleRows)) });
    const { container } = show(specOf());
    await loaded(container);
    const plot = screen.getByTestId("events-plot");
    fireEvent.mouseMove(plot, pointOf(at(140), 0));
    expect(Math.abs((useTimeStore.getState().hoverNs ?? 0) - at(140))).toBeLessThan(1e6);
    const tip = await screen.findByRole("tooltip");
    expect(tip.textContent).toContain("HALT");
    expect(tip.textContent).toContain("autonomy_manager_state.state");
    expect(tip.textContent).toContain("0:40");
    fireEvent.mouseLeave(plot);
    expect(useTimeStore.getState().hoverNs).toBeNull();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("offers a Tooltip shelf and shows its values on hover", async () => {
    const tips = {
      "vesc1_current.data": "12.300000190734863",
      "errors_counter.data": "9007199254740993",
      "estop.data": null,
    };
    const rows = sampleRows.map((r) => ({ ...r, tips }));
    mockFetch({ [QUERY]: () => arrowResponse(eventsTable(rows)) });
    let spec = specOf();
    for (const f of Object.keys(tips)) spec = addFieldToSpec(spec, f, "tooltip");
    const { container } = show(spec);
    await loaded(container);
    const plot = screen.getByTestId("events-plot");
    fireEvent.mouseMove(plot, pointOf(at(140), 0));
    const tip = await screen.findByRole("tooltip");
    const texts = [...tip.querySelectorAll('[data-testid="events-tooltip-value"]')].map(
      (e) => e.textContent,
    );
    // rounded for reading with the unit; a large integer keeps its digits; no sample says so
    expect(texts).toEqual([
      "vesc1_current.data: 12.3 A",
      "errors_counter.data: 9007199254740993",
      "estop.data: no sample",
    ]);
    // the same for the item chosen with the keyboard
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(screen.getByTestId("events-live")).toHaveTextContent("vesc1_current.data: 12.3 A");
  });

  it("Enter on a focused lane item moves the playhead", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(eventsTable(sampleRows)) });
    const { container } = show(specOf());
    await loaded(container);
    const plot = screen.getByTestId("events-plot");
    expect(plot.tabIndex).toBe(0);
    plot.focus();
    // the first item of the first lane, then the next one
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(screen.getByTestId("events-focus")).toBeInTheDocument();
    expect(screen.getByTestId("events-live")).toHaveTextContent("HALT");
    fireEvent.keyDown(plot, { key: "Enter" });
    expect(useTimeStore.getState().playheadNs).toBe(at(130));
    // down to the errors lane: its marker nearest in time
    fireEvent.keyDown(plot, { key: "ArrowDown" });
    expect(screen.getByTestId("events-live")).toHaveTextContent("+1");
    fireEvent.keyDown(plot, { key: "Enter" });
    expect(useTimeStore.getState().playheadNs).toBe(at(150));
    fireEvent.keyDown(plot, { key: "Escape" });
    expect(screen.queryByTestId("events-focus")).toBeNull();
  });

  it("the playhead line follows the store and the svg export draws it", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(eventsTable(sampleRows)) });
    const spec = specOf();
    const { container } = show(spec);
    await loaded(container);
    const chart = echarts.getInstanceByDom(screen.getByTestId("events-chart"));
    act(() => useTimeStore.getState().setPlayhead(at(150)));
    await waitFor(() => {
      const series = (chart?.getOption().series ?? []) as {
        id?: string;
        markLine?: { data?: { xAxis?: number }[] };
      }[];
      const overlay = series.find((s) => s.id === "overlay");
      expect(overlay?.markLine?.data?.map((d) => d.xAxis)).toEqual([at(150)]);
    });
    const svg = await (await getViewHandle(spec.id)?.toSvg())?.text();
    expect(svg?.startsWith("<svg")).toBe(true);
    expect(svg).toContain("HALT");
  });

  it("forgets the keyboard choice when the data changes", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(eventsTable(sampleRows)) });
    const { container } = show(specOf());
    await loaded(container);
    const plot = screen.getByTestId("events-plot");
    plot.focus();
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(screen.getByTestId("events-focus")).toBeInTheDocument();
    // a new window brings a new result: the index pair would name another item
    act(() => useTimeStore.getState().setWindow({ t0_ns: at(110), t1_ns: at(210) }));
    await waitFor(() => expect(screen.queryByTestId("events-focus")).toBeNull());
    expect(screen.getByTestId("events-live")).toHaveTextContent("");
    fireEvent.keyDown(plot, { key: "Enter" });
    expect(useTimeStore.getState().playheadNs).toBeNull();
  });

  it("says when every lane is hidden and shows them again", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(eventsTable(sampleRows)) });
    const spec = { ...specOf(), style: { hidden: [...FIELDS] } };
    const { onChange } = show(spec);
    expect(await screen.findByText("Every lane of this view is hidden.")).toBeInTheDocument();
    expect(screen.queryByTestId("events-plot")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all lanes" }));
    expect(onChange.mock.calls[0]?.[0].style).toEqual({ hidden: [] });
  });

  it("a view without a chart gives no image", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(eventsTable(sampleRows)) });
    const spec = { ...specOf(), style: { hidden: [...FIELDS] } };
    show(spec);
    await expect(getViewHandle(spec.id)?.toPng()).rejects.toBeInstanceOf(NothingDrawnError);
    await expect(getViewHandle(spec.id)?.toSvg()).rejects.toBeInstanceOf(NothingDrawnError);
  });

  it("hidden event lanes are not requested", async () => {
    const { calls } = mockFetch({ [QUERY]: () => arrowResponse(eventsTable(sampleRows)) });
    const spec = { ...specOf(), style: { hidden: ["errors_counter.data"] } };
    const { container } = show(spec);
    await loaded(container);
    expect(calls).toHaveLength(1);
    const asked = (calls[0]?.body as QueryRequest).view.encodings.y.map((e) => e.field);
    expect(asked).toEqual(["autonomy_manager_state.state", "warnings_counter.data"]);
  });

  it("a view with every lane hidden asks the server for nothing", async () => {
    const { calls } = mockFetch({ [QUERY]: () => arrowResponse(eventsTable(sampleRows)) });
    show({ ...specOf(), style: { hidden: [...FIELDS] } });
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(calls).toHaveLength(0);
  });

  it("typing a title does not rebuild the option", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(eventsTable(sampleRows)) });
    const spec = specOf();
    const { container, rerender } = show(spec);
    await loaded(container);
    const chart = echarts.getInstanceByDom(screen.getByTestId("events-chart"));
    const setOption = vi.spyOn(chart as echarts.ECharts, "setOption");
    const next = { ...spec, title: "State" };
    rerender(
      <EventsRenderer spec={next} ctx={ctx} width={WIDTH} height={HEIGHT} onChange={vi.fn()} />,
    );
    expect(setOption).not.toHaveBeenCalled();
  });
});
