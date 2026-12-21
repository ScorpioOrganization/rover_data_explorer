import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as echarts from "echarts/core";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { createQueryClient } from "../../data/queryClient";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { arrowResponse, arrowTable, f64, i64, utf8 } from "../../test/arrow";
import { mockFetch } from "../../test/fetchMock";
import { S0, at, testSchema } from "../../test/fixtures/schema";
import { NothingDrawnError, getViewHandle } from "../viewHandles";
import { GRID } from "./buildOption";
import { TimeSeriesRenderer } from "./Renderer";
import { sessionWindow } from "../../model/time";

const KEY = testSchema.session_key;
const QUERY = `POST /api/v1/sessions/${KEY}/query`;
const ctx = makeSchemaContext(testSchema);
const session = { t0_ns: S0, t1_ns: at(600) };
const WIDTH = 800;
const HEIGHT = 400;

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
  useSessionStore.setState({ key: KEY, schema: testSchema, ctx });
  useTimeStore.getState().init(session, { t0_ns: at(100), t1_ns: at(200) });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDTH);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(HEIGHT);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
    fakeContext()) as unknown as HTMLCanvasElement["getContext"]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function result(rows: { series: string; s: number; v: number }[], meta: Record<string, string>) {
  return arrowTable(
    {
      series: utf8(rows.map((r) => r.series)),
      t_ns: i64(rows.map((r) => at(r.s))),
      v: f64(rows.map((r) => r.v)),
      v_min: f64(rows.map((r) => r.v)),
      v_max: f64(rows.map((r) => r.v)),
    },
    {
      "rde.kind": "timeseries",
      "rde.downsampled": "false",
      "rde.base_entry": "",
      "rde.rows_in_window": String(rows.length),
      "rde.rows_after_conditions": String(rows.length),
      "rde.unmatched_series": "[]",
      "rde.bucket_ns": "0",
      "rde.null_stamp_rows": "{}",
      ...meta,
    },
  );
}

const currentRows = [
  { series: "vesc1_current.data", s: 110, v: 1 },
  { series: "vesc1_current.data", s: 159.5, v: 2 },
];

function show(spec: ViewSpec, onChange = vi.fn<(next: ViewSpec) => void>(), width = WIDTH) {
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = render(
    <TimeSeriesRenderer spec={spec} ctx={ctx} width={width} height={HEIGHT} onChange={onChange} />,
    { wrapper },
  );
  return { ...view, onChange };
}

const currentSpec = () => addFieldToSpec(emptyViewSpec("timeseries"), "vesc1_current.data");

// x pixel of a time in the plot of the default window (one Y axis)
function xOf(ns: number): number {
  const { t0_ns, t1_ns } = { t0_ns: at(100), t1_ns: at(200) };
  const left = GRID.left;
  const right = WIDTH - GRID.right;
  return left + ((ns - t0_ns) / (t1_ns - t0_ns)) * (right - left);
}

const near = (a: number | null | undefined, b: number) =>
  expect(Math.abs((a ?? Number.NaN) - b)).toBeLessThan(1e6);

describe("Renderer", () => {
  it("shows the empty state when no fields are on the shelves", () => {
    const { calls } = mockFetch({});
    show(emptyViewSpec("timeseries"));
    expect(screen.getByText("Drag fields from the data tree onto X, Y, Color")).toBeInTheDocument();
    expect(screen.queryByTestId("timeseries-plot")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("says how many axes do not fit into a narrow view", async () => {
    const fields = ["vesc1_current.data", "vesc1_temperature.data", "robot_pose.pose.position.x"];
    mockFetch({
      [QUERY]: () =>
        arrowResponse(
          result(
            fields.map((series) => ({ series, s: 110, v: 1 })),
            {},
          ),
        ),
    });
    const spec = {
      ...fields.reduce((s, f) => addFieldToSpec(s, f, "y"), emptyViewSpec("timeseries")),
      style: { axes: { "vesc1_temperature.data": 1, "robot_pose.pose.position.x": 2 } },
    };
    show(spec, undefined, 300);
    expect(await screen.findByTestId("undrawn-axes")).toHaveTextContent("1 axis does not fit.");
    cleanup();
    show(spec, undefined, 1000);
    await waitFor(() => expect(document.querySelector("[data-rows='3']")).not.toBeNull());
    expect(screen.queryByTestId("undrawn-axes")).toBeNull();
  });

  it("says that a split has more values than it draws", async () => {
    const rows = [{ series: "vesc1_current.data|1", s: 110, v: 1 }];
    mockFetch({
      [QUERY]: () => arrowResponse(result(rows, { "rde.split_values_left_out": "585" })),
    });
    show(currentSpec());
    expect(await screen.findByTestId("split-left-out")).toHaveTextContent(
      "585 values of Split by are left out, those with the fewest samples.",
    );
    cleanup();
    mockFetch({
      [QUERY]: () => arrowResponse(result(rows, { "rde.split_values_left_out": "0" })),
    });
    show(currentSpec());
    await waitFor(() => expect(document.querySelector("[data-rows='1']")).not.toBeNull());
    expect(screen.queryByTestId("split-left-out")).toBeNull();
  });

  it("shows the tolerance banner for a partially unmatched series", async () => {
    mockFetch({
      [QUERY]: () =>
        arrowResponse(
          result(
            [
              { series: "vesc1_current.data|1", s: 110, v: 1 },
              { series: "vesc1_current.data|1", s: 120, v: 2 },
            ],
            { "rde.unmatched_series": '["vesc1_temperature.data"]' },
          ),
        ),
    });
    let spec = addFieldToSpec(currentSpec(), "vesc1_temperature.data");
    spec = addFieldToSpec(spec, "autonomy_manager_state.state", "split");
    const { container } = show(spec);
    await waitFor(() =>
      expect(container.querySelector('[data-reason="tolerance_too_small"]')).not.toBeNull(),
    );
    expect(container.querySelector(".rde-empty-banner")).not.toBeNull();
    // the chart stays below the banner
    expect(screen.getByTestId("timeseries-plot")).toBeInTheDocument();
  });

  it("shows the rows left out for a null header stamp", async () => {
    mockFetch({
      [QUERY]: () =>
        arrowResponse(result(currentRows, { "rde.null_stamp_rows": '{"vesc1_current.data":3}' })),
    });
    show(currentSpec());
    expect(await screen.findByText(/3 rows .*vesc1_current\.data/)).toBeInTheDocument();
  });

  it("hover sets hoverNs and another view's hover draws the crosshair line", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(result(currentRows, {})) });
    const { container } = show(currentSpec());
    const plot = screen.getByTestId("timeseries-plot");
    await waitFor(() => expect(container.querySelector("[data-rows]")).not.toBeNull());

    fireEvent.mouseMove(plot, { clientX: xOf(at(160)), clientY: 200 });
    near(useTimeStore.getState().hoverNs, at(160));
    // the tooltip lists the previous sample (159.5 s, within the 1.25 s hold) of the series
    const tip = await screen.findByRole("tooltip");
    expect(tip.textContent).toContain("vesc1_current.data");
    expect(tip.textContent).toContain("2 A");

    fireEvent.mouseLeave(plot);
    expect(useTimeStore.getState().hoverNs).toBeNull();
    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => useTimeStore.getState().setHover(at(170)));
    const chart = echarts.getInstanceByDom(screen.getByTestId("timeseries-chart"));
    await waitFor(() => {
      const series = (chart?.getOption().series ?? []) as {
        id?: string;
        markLine?: { data?: { xAxis?: number }[] };
      }[];
      const overlay = series.find((s) => s.id === "overlay");
      expect(overlay?.markLine?.data?.map((d) => d.xAxis)).toEqual([at(170)]);
    });
  });

  describe("tooltip of a series with time bins", () => {
    const MINUTE = { "rde.bucket_ns": "60000000000" };
    const STATE = "autonomy_manager_state.state";
    type Aggregate = ViewSpec["encodings"]["y"][number]["aggregate"];
    /** The value in the tooltip 40 s after the start of a bin of `field`. */
    async function valueAt(field: string, aggregate: Aggregate, v: number, shelf: "y" | "tooltip") {
      const series = shelf === "tooltip" ? `tooltip:${field}` : field;
      const rows = [
        { series: "vesc1_current.data", s: 120, v: 0.5 },
        { series: "vesc1_current.data", s: 180, v: 0.5 },
        ...(series === "vesc1_current.data" ? [] : [{ series, s: 120, v }]),
      ].map((r) => (r.series === series ? { ...r, v } : r));
      mockFetch({ [QUERY]: () => arrowResponse(result(rows, MINUTE)) });
      const spec = addFieldToSpec(
        addFieldToSpec(currentSpec(), "@time", "x"),
        field,
        shelf === "tooltip" ? "tooltip" : "y",
      );
      const { encodings: e } = spec;
      const own = (y: (typeof e.y)[number]) => (y.field === field ? { ...y, aggregate } : y);
      const { container, unmount } = show({
        ...spec,
        encodings: {
          ...e,
          x: { ...e.x!, bin: { time_ns: 60e9 } },
          y: e.y.map(own),
          tooltip: e.tooltip.map(own),
        },
      });
      await waitFor(() => expect(container.querySelector("[data-rows]")).not.toBeNull());
      fireEvent.mouseMove(screen.getByTestId("timeseries-plot"), {
        clientX: xOf(at(160)),
        clientY: 200,
      });
      await screen.findByRole("tooltip");
      const row = container.querySelector(`[data-series="${series}"] .rde-ts-tooltip-value`);
      const text = row?.textContent;
      unmount();
      return text;
    }

    it("shows the value of the bin over its whole width", async () => {
      expect(await valueAt("vesc1_current.data", null, 5, "y")).toBe("5 A");
      expect(await valueAt("vesc1_current.data", "max", 7, "y")).toBe("7 A");
    });

    it("a count and a mean of states are plain numbers", async () => {
      expect(await valueAt("vesc1_current.data", "count", 60, "y")).toBe("60");
      expect(await valueAt("vesc1_temperature.data", "count", 6, "tooltip")).toBe("6");
      // the server takes the mean without an aggregate
      expect(await valueAt(STATE, null, 1, "tooltip")).toBe("1");
      expect(await valueAt(STATE, "max", 1, "tooltip")).toMatch(/ \(1\)$/);
    });
  });

  it("a view without a chart gives no image", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(result([], {})) });
    const spec = currentSpec();
    show(spec);
    await screen.findByTestId("empty-state");
    await expect(getViewHandle(spec.id)?.toPng()).rejects.toBeInstanceOf(NothingDrawnError);
    await expect(getViewHandle(spec.id)?.toSvg()).rejects.toBeInstanceOf(NothingDrawnError);
  });

  it("drag selects a window and double click resets", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(result(currentRows, {})) });
    const { onChange } = show(currentSpec());
    const plot = screen.getByTestId("timeseries-plot");

    fireEvent.mouseDown(plot, { clientX: xOf(at(120)), clientY: 200, button: 0 });
    fireEvent.mouseMove(plot, { clientX: xOf(at(140)), clientY: 200 });
    expect(screen.getByTestId("timeseries-selection")).toBeInTheDocument();
    fireEvent.mouseUp(plot, { clientX: xOf(at(140)), clientY: 200, button: 0 });
    const w = useTimeStore.getState().window;
    near(w?.t0_ns, at(120));
    near(w?.t1_ns, at(140));
    expect(screen.queryByTestId("timeseries-selection")).toBeNull();

    fireEvent.doubleClick(plot, { clientX: xOf(at(130)), clientY: 200 });
    expect(useTimeStore.getState().window).toEqual(session);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("playhead and linked hover changes do not rebuild the chart", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(result(currentRows, {})) });
    const { container } = show(currentSpec());
    await waitFor(() => expect(container.querySelector("[data-rows]")).not.toBeNull());
    const chart = echarts.getInstanceByDom(screen.getByTestId("timeseries-chart"));
    expect(chart).toBeDefined();
    const setOption = vi.spyOn(chart as echarts.ECharts, "setOption");
    const markLines = () => {
      const series = (chart?.getOption().series ?? []) as {
        id?: string;
        markLine?: { data?: { xAxis?: number }[] };
      }[];
      return series.find((s) => s.id === "overlay")?.markLine?.data?.map((d) => d.xAxis);
    };

    act(() => useTimeStore.getState().setPlayhead(at(150)));
    act(() => useTimeStore.getState().setHover(at(170)));
    expect(markLines()).toEqual([at(150), at(170)]);
    act(() => useTimeStore.getState().setHover(null));
    expect(markLines()).toEqual([at(150)]);

    expect(setOption).toHaveBeenCalled();
    const rebuilt = setOption.mock.calls.filter(
      (c) => (c[1] as { notMerge?: boolean } | undefined)?.notMerge === true,
    );
    expect(rebuilt).toEqual([]);
  });

  it("draws a playhead set before the chart exists", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(result(currentRows, {})) });
    useTimeStore.getState().setPlayhead(at(140));
    show(currentSpec());
    const chart = echarts.getInstanceByDom(screen.getByTestId("timeseries-chart"));
    await waitFor(() => {
      const series = (chart?.getOption().series ?? []) as {
        id?: string;
        markLine?: { data?: { xAxis?: number }[] };
      }[];
      const overlay = series.find((s) => s.id === "overlay");
      expect(overlay?.markLine?.data?.map((d) => d.xAxis)).toEqual([at(140)]);
    });
  });

  it("the svg export draws the playhead", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(result(currentRows, {})) });
    const spec = currentSpec();
    const { container } = show(spec);
    await waitFor(() => expect(container.querySelector("[data-rows]")).not.toBeNull());
    const handle = getViewHandle(spec.id);
    expect(handle).toBeDefined();
    const without = await (await handle?.toSvg())?.text();
    act(() => useTimeStore.getState().setPlayhead(at(150)));
    const svg = await (await handle?.toSvg())?.text();
    expect(svg?.startsWith("<svg")).toBe(true);
    // one more path: the playhead line
    const paths = (text: string | undefined) => (text?.match(/<path/g) ?? []).length;
    expect(paths(svg)).toBe(paths(without) + 1);
  });

  it("the svg export carries the notes of the view", async () => {
    const meta = { "rde.split_values_left_out": "585" };
    mockFetch({ [QUERY]: () => arrowResponse(result(currentRows, meta)) });
    const spec = currentSpec();
    show(spec);
    await screen.findByTestId("split-left-out");
    const svg = await (await getViewHandle(spec.id)?.toSvg())?.text();
    expect(svg).toContain("585 values of Split by are left out");
  });

  it("double click on a pinned view shows the whole session in it", () => {
    mockFetch({ [QUERY]: () => arrowResponse(result(currentRows, {})) });
    const pinned: ViewSpec = {
      ...currentSpec(),
      time: { scope: "pinned", t0_ns: at(100), t1_ns: at(200) },
    };
    const { onChange } = show(pinned);
    fireEvent.doubleClick(screen.getByTestId("timeseries-plot"), {
      clientX: xOf(at(130)),
      clientY: 200,
    });
    expect(onChange.mock.calls[0]?.[0].time).toEqual({
      scope: "pinned",
      ...sessionWindow(S0, at(600)),
    });
    // the global window stays
    expect(useTimeStore.getState().window).toEqual({ t0_ns: at(100), t1_ns: at(200) });
  });

  it("drag on a pinned view changes its pinned interval", () => {
    mockFetch({ [QUERY]: () => arrowResponse(result(currentRows, {})) });
    const pinned: ViewSpec = {
      ...currentSpec(),
      time: { scope: "pinned", t0_ns: at(100), t1_ns: at(200) },
    };
    const { onChange } = show(pinned);
    const plot = screen.getByTestId("timeseries-plot");
    fireEvent.mouseDown(plot, { clientX: xOf(at(150)), clientY: 200, button: 0 });
    fireEvent.mouseMove(plot, { clientX: xOf(at(170)), clientY: 200 });
    fireEvent.mouseUp(plot, { clientX: xOf(at(170)), clientY: 200, button: 0 });
    expect(useTimeStore.getState().window).toEqual({ t0_ns: at(100), t1_ns: at(200) });
    const next = onChange.mock.calls[0]?.[0];
    expect(next?.time.scope).toBe("pinned");
    if (next?.time.scope === "pinned") {
      near(next.time.t0_ns, at(150));
      near(next.time.t1_ns, at(170));
    }
  });

  it("typing a title does not rebuild the chart", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(result(currentRows, {})) });
    const spec = currentSpec();
    const { container, rerender } = show(spec);
    await waitFor(() => expect(container.querySelector("[data-rows]")).not.toBeNull());
    const chart = echarts.getInstanceByDom(screen.getByTestId("timeseries-chart"));
    const setOption = vi.spyOn(chart as echarts.ECharts, "setOption");
    rerender(
      <TimeSeriesRenderer
        spec={{ ...spec, title: "Current" }}
        ctx={ctx}
        width={WIDTH}
        height={HEIGHT}
        onChange={vi.fn()}
      />,
    );
    expect(setOption).not.toHaveBeenCalled();
  });
});
