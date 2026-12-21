import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Table } from "apache-arrow";
import * as echarts from "echarts/core";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { createQueryClient } from "../../data/queryClient";
import type { SessionSchema } from "../../model/generated/SessionSchema";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { sessionWindow } from "../../model/time";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { arrowResponse } from "../../test/arrow";
import { apiErrorResponse, mockFetch } from "../../test/fetchMock";
import { at } from "../../test/fixtures/schema";
import { TEST_SCHEMA, makeTable } from "../common2d";
import { NothingDrawnError, getViewHandle } from "../viewHandles";
import { GRID } from "./chartOption";
import { defaults } from "./defaults";
import { Map2dRenderer } from "./Map2dRenderer";

const KEY = TEST_SCHEMA.session_key;
const QUERY = `POST /api/v1/sessions/${KEY}/query`;
const ctx = makeSchemaContext(TEST_SCHEMA);
const WIDTH = 800;
const HEIGHT = 400;
const ns = (s: number) => BigInt(at(s));

// jsdom has no canvas: a 2d context whose methods do nothing (as in common/echarts.test.tsx).
function fakeContext(): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop === "measureText") return (s: string) => ({ width: s.length * 6 });
      if (prop === "canvas") return document.createElement("canvas");
      if (prop.endsWith("Gradient")) return () => ({ addColorStop: () => undefined });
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
  useSessionStore.setState({ key: KEY, schema: TEST_SCHEMA, ctx });
  useTimeStore.getState().init(sessionWindow(TEST_SCHEMA.start_ns, TEST_SCHEMA.end_ns));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDTH);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(HEIGHT);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
    fakeContext()) as unknown as HTMLCanvasElement["getContext"]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const base = (rows: number, meta: Record<string, string>) => ({
  "rde.kind": "map2d",
  "rde.downsampled": "false",
  "rde.base_entry": "robot_pose",
  "rde.rows_in_window": String(rows),
  "rde.rows_after_conditions": String(rows),
  "rde.unmatched_series": "[]",
  "rde.bucket_ns": "0",
  "rde.null_stamp_rows": "{}",
  ...meta,
});

/** Poses (0, 0), (10, 0), (20, 0) at 0, 1 and 2 s. */
function points(meta: Record<string, string> = {}): Table {
  return makeTable(
    {
      x: [0, 10, 20],
      y: [0, 0, 0],
      color: [0, 1, 2],
      size: [null, null, null],
      split: [null, null, null],
      t_ns: [ns(0), ns(1), ns(2)],
      segment: [0, 0, 0],
    },
    base(3, { "rde.total_rows": "3", ...meta }),
  );
}

/** Three cells of 2 m. */
function cells(meta: Record<string, string> = {}): Table {
  return makeTable(
    {
      x0: [0, 2, 10],
      x1: [2, 4, 12],
      y0: [0, 0, 4],
      y1: [2, 2, 6],
      value: [-60, -75, -90],
      count: [4, 1, 9],
      split: [null, null, null],
      label: [null, null, null],
    },
    base(14, { "rde.bin_x": "2", "rde.bin_y": "2", "rde.bins_raised": "false", ...meta }),
  );
}

const isBinned = (body: unknown) => (body as { view: ViewSpec }).view.encodings.x?.bin !== null;

function serve(c: Table, p: Table) {
  return mockFetch({ [QUERY]: (call) => arrowResponse(isBinned(call.body) ? c : p) });
}

/** The default map without overlays. */
const pathSpec = (): ViewSpec => ({ ...defaults(ctx), style: { overlays: [] } });

function heatSpec(style: Record<string, unknown> = {}): ViewSpec {
  const spec = addFieldToSpec(pathSpec(), "routerboard_base_link_2_4ghz.signal_dbm", "color");
  const e = spec.encodings;
  const bin = { width: 2 };
  return {
    ...spec,
    encodings: {
      ...e,
      x: e.x && { ...e.x, bin },
      y: e.y.map((y) => ({ ...y, bin })),
      color: e.color && { ...e.color, aggregate: "mean" },
    },
    style: { overlays: [], ...style },
  };
}

function show(spec: ViewSpec, c = ctx) {
  const onChange = vi.fn<(next: ViewSpec) => void>();
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const ui = (s: ViewSpec) => (
    <Map2dRenderer spec={s} ctx={c} width={WIDTH} height={HEIGHT} onChange={onChange} />
  );
  const view = render(ui(spec), { wrapper });
  return { ...view, onChange, update: (s: ViewSpec) => view.rerender(ui(s)) };
}

const root = () => screen.getByTestId("map2d");
const seriesData = (id: string, layer = "map2d-chart") => {
  const chart = echarts.getInstanceByDom(screen.getByTestId(layer));
  const list = (chart?.getOption().series ?? []) as { id?: string; data?: unknown[] }[];
  return list.find((s) => s.id === id)?.data;
};

describe("Map2dRenderer", () => {
  it("draws only the cells in the result", async () => {
    serve(cells(), points());
    show(heatSpec());
    await waitFor(() => expect(root()).toHaveAttribute("data-cell-count", "3"));
    expect(root()).not.toHaveAttribute("data-point-count");
    await waitFor(() => expect(seriesData("main")).toHaveLength(3));
  });

  it("hides cells with fewer samples than the minimum", async () => {
    serve(cells(), points());
    show(heatSpec({ min_count: 4 }));
    await waitFor(() => expect(root()).toHaveAttribute("data-cell-count", "2"));
  });

  it("says when the server enlarged the cells", async () => {
    serve(cells({ "rde.bins_raised": "true", "rde.bin_x": "8", "rde.bin_y": "8" }), points());
    show(heatSpec());
    expect(await screen.findByText(/cells are 8 m/i)).toBeInTheDocument();
  });

  it("keeps the old result on screen while a switch to the heatmap loads", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => (release = done));
    mockFetch({
      [QUERY]: async (call) => {
        if (!isBinned(call.body)) return arrowResponse(points());
        await gate;
        return arrowResponse(cells());
      },
    });
    const { update } = show(pathSpec());
    await waitFor(() => expect(root()).toHaveAttribute("data-point-count", "3"));
    update({ ...heatSpec(), id: "other" });
    expect(root()).toHaveAttribute("data-point-count", "3");
    act(() => release());
    await waitFor(() => expect(root()).toHaveAttribute("data-cell-count", "3"));
  });

  it("no brush without position fields", () => {
    const { calls } = mockFetch({});
    const schema: SessionSchema = {
      ...TEST_SCHEMA,
      topics: TEST_SCHEMA.topics.filter((t) => t.entry === "vesc1_current"),
    };
    const small = makeSchemaContext(schema);
    const { container } = show(defaults(small), small);
    expect(container.querySelector('[data-reason="no_fields"]')).not.toBeNull();
    expect(screen.getByText(/no topic with a position/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Select area" })).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("does not query with an X alone", () => {
    const { calls } = mockFetch({});
    const spec = pathSpec();
    const { container } = show({ ...spec, encodings: { ...spec.encodings, y: [] } });
    expect(container.querySelector('[data-reason="no_fields"]')).not.toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("names a topic the session lacks", async () => {
    mockFetch({ [QUERY]: () => apiErrorResponse(400, "unknown_entry") });
    const small = makeSchemaContext({
      ...TEST_SCHEMA,
      topics: TEST_SCHEMA.topics.filter((t) => t.entry !== "robot_pose"),
    });
    const { container } = show(pathSpec(), small);
    expect(container.querySelector('[data-reason="topic_missing"]')?.textContent).toContain(
      "robot_pose",
    );
  });

  it("Add as condition calls addCondition with the brushed area", async () => {
    serve(cells(), points());
    show(pathSpec());
    await waitFor(() => expect(root()).toHaveAttribute("data-point-count", "3"));
    expect(screen.queryByRole("button", { name: "Add as condition" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Select area" }));
    const plot = screen.getByTestId("map2d-brush");
    // from right to left over the whole width of the plot area
    const right = WIDTH - GRID.right;
    fireEvent.mouseDown(plot, { clientX: right, clientY: 100, button: 0 });
    fireEvent.mouseMove(document, { clientX: GRID.left, clientY: 200 });
    fireEvent.mouseUp(document, { clientX: GRID.left, clientY: 200 });
    fireEvent.click(screen.getByRole("button", { name: "Add as condition" }));
    const added = useWorkspaceStore.getState().conditions;
    expect(added).toHaveLength(1);
    const e = added[0]?.expr;
    if (e?.type !== "in_area") throw new Error("not an area");
    // the x axis shows 0 to 20 m with 5 % around
    expect(e.x0).toBeCloseTo(-1, 6);
    expect(e.x1).toBeCloseTo(21, 6);
    const perPixel = 22 / (right - GRID.left);
    expect(e.y1 - e.y0).toBeCloseTo(100 * perPixel, 6);
    expect(added[0]?.mode).toBe("highlight");
    // the area is used: the offer goes away
    expect(screen.queryByRole("button", { name: "Add as condition" })).toBeNull();
  });

  it("shows the downsampled notice with the total", async () => {
    serve(cells(), points({ "rde.downsampled": "true", "rde.total_rows": "90000" }));
    show(pathSpec());
    expect(await screen.findByText(/3 of 90000 points/)).toBeInTheDocument();
  });

  it("moves the robot with the playhead and says when there is no pose", async () => {
    serve(cells(), points());
    show(pathSpec());
    await waitFor(() => expect(root()).toHaveAttribute("data-point-count", "3"));
    expect(screen.queryByText(/no pose/i)).toBeNull();
    act(() => useTimeStore.getState().setPlayhead(at(1.5)));
    await waitFor(() =>
      expect(seriesData("robot", "map2d-moving")).toMatchObject([
        { value: [10, 0], symbolRotate: expect.closeTo(180 / Math.PI - 90) },
      ]),
    );
    act(() => useTimeStore.getState().setPlayhead(at(90)));
    await waitFor(() => expect(seriesData("robot", "map2d-moving")).toEqual([]));
    expect(screen.getByText(/no pose/i)).toBeInTheDocument();
  });

  it("a playhead move draws only the layer on top, not the path", async () => {
    serve(cells(), points());
    show(pathSpec());
    await waitFor(() => expect(seriesData("main")).toHaveLength(3));
    const chart = echarts.getInstanceByDom(screen.getByTestId("map2d-chart"));
    const setOption = vi.spyOn(chart as echarts.ECharts, "setOption");
    act(() => useTimeStore.getState().setPlayhead(at(1)));
    expect(seriesData("robot", "map2d-moving")).toHaveLength(1);
    expect(setOption).not.toHaveBeenCalled();
  });

  it("a zoom moves the layer on top with the map", async () => {
    serve(cells(), points());
    show(pathSpec());
    await waitFor(() => expect(seriesData("main")).toHaveLength(3));
    const axis = (layer: string) => {
      const option = echarts.getInstanceByDom(screen.getByTestId(layer))?.getOption();
      return (option?.xAxis as { min?: number; max?: number }[])[0];
    };
    expect(axis("map2d-moving")).toMatchObject({ min: -1, max: 21 });
    act(() => {
      echarts.getInstanceByDom(screen.getByTestId("map2d-chart"))?.dispatchAction({
        type: "dataZoom",
        batch: ["zoomX", "zoomY"].map((dataZoomId) => ({ dataZoomId, start: 25, end: 75 })),
      });
    });
    await waitFor(() => expect(axis("map2d-moving")).toMatchObject({ min: 4.5, max: 15.5 }));
  });

  it("keeps one scale when a zoom out stops at an edge of one axis", async () => {
    serve(cells(), points());
    show(pathSpec());
    await waitFor(() => expect(seriesData("main")).toHaveLength(3));
    const chart = echarts.getInstanceByDom(screen.getByTestId("map2d-chart"));
    const zoomed = () =>
      (chart?.getOption().dataZoom as { start: number; end: number }[]).map((z) => [
        Math.round(z.start),
        Math.round(z.end),
      ]);
    // the wheel at the right edge: X cannot grow to the left, Y can
    act(() => {
      chart?.dispatchAction({
        type: "dataZoom",
        batch: [
          { dataZoomId: "zoomX", start: 0, end: 20 },
          { dataZoomId: "zoomY", start: 30, end: 70 },
        ],
      });
    });
    await waitFor(() =>
      expect(zoomed()).toEqual([
        [0, 40],
        [30, 70],
      ]),
    );
    const top = echarts.getInstanceByDom(screen.getByTestId("map2d-moving"))?.getOption();
    const x = (top?.xAxis as { min: number; max: number }[])[0];
    expect(x?.min).toBeCloseTo(-1, 6);
    expect(x?.max).toBeCloseTo(7.8, 6);
  });

  it("a zoom out that ends at the whole map is no zoom", async () => {
    let table = points();
    mockFetch({ [QUERY]: () => arrowResponse(table) });
    const spec = pathSpec();
    const { update } = show(spec);
    await waitFor(() => expect(seriesData("main")).toHaveLength(3));
    // X stopped at its edge, Y shows everything
    act(() => {
      echarts.getInstanceByDom(screen.getByTestId("map2d-chart"))?.dispatchAction({
        type: "dataZoom",
        batch: [
          { dataZoomId: "zoomX", start: 0, end: 20 },
          { dataZoomId: "zoomY", start: 0, end: 100 },
        ],
      });
    });
    // a larger map later: all of it is shown
    const t_ns = [ns(0), ns(1), ns(2)];
    const none = [null, null, null];
    table = makeTable(
      {
        x: [0, 10, 200],
        y: [0, 0, 0],
        color: none,
        size: none,
        split: none,
        t_ns,
        segment: [0, 0, 0],
      },
      base(3, { "rde.total_rows": "3" }),
    );
    update(addFieldToSpec(spec, "vesc1_current.data", "color"));
    const max = () => {
      const o = echarts.getInstanceByDom(screen.getByTestId("map2d-moving"))?.getOption();
      return (o?.xAxis as { max: number }[])[0]?.max;
    };
    await waitFor(() => expect(max()).toBeCloseTo(210, 6));
  });

  it("forgets the zoom when an axis becomes another field", async () => {
    serve(cells(), points());
    const spec = pathSpec();
    const { update } = show(spec);
    await waitFor(() => expect(seriesData("main")).toHaveLength(3));
    act(() => {
      echarts.getInstanceByDom(screen.getByTestId("map2d-chart"))?.dispatchAction({
        type: "dataZoom",
        batch: ["zoomX", "zoomY"].map((dataZoomId) => ({ dataZoomId, start: 25, end: 75 })),
      });
    });
    const min = () => {
      const o = echarts.getInstanceByDom(screen.getByTestId("map2d-moving"))?.getOption();
      return (o?.xAxis as { min: number }[])[0]?.min;
    };
    await waitFor(() => expect(min()).toBe(4.5));
    const e = spec.encodings;
    const z = e.x && { ...e.x, field: "robot_pose.pose.position.z" };
    update({ ...spec, encodings: { ...e, x: z } });
    await waitFor(() => expect(min()).toBe(-1));
  });

  it("outside its time window the view draws no robot and says why", async () => {
    serve(cells(), points());
    const spec = pathSpec();
    const time = { scope: "pinned" as const, t0_ns: at(0), t1_ns: at(60) };
    show({ ...spec, time });
    act(() => useTimeStore.getState().setPlayhead(at(1)));
    await waitFor(() => expect(seriesData("robot", "map2d-moving")).toHaveLength(1));
    act(() => useTimeStore.getState().setPlayhead(at(90)));
    await waitFor(() => expect(seriesData("robot", "map2d-moving")).toEqual([]));
    expect(screen.getByText(/playhead is outside the time window/i)).toBeInTheDocument();
    expect(screen.queryByText(/no pose/i)).toBeNull();
  });

  it("offers no area for X and Y of two topics", async () => {
    serve(cells(), points());
    const spec = pathSpec();
    const e = spec.encodings;
    const y = e.y.map((enc) => ({ ...enc, field: "path_planner_set_goal.position.y" }));
    show({ ...spec, encodings: { ...e, y } });
    await waitFor(() => expect(root()).toHaveAttribute("data-point-count", "3"));
    expect(screen.queryByRole("button", { name: "Select area" })).toBeNull();
  });

  it("says when the minimum count hides every cell", async () => {
    serve(cells(), points());
    show(heatSpec({ min_count: 50 }));
    expect(await screen.findByText(/no cell has 50 samples/i)).toBeInTheDocument();
  });

  it("keeps the old colour name until the new colour is here", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => (release = done));
    mockFetch({
      [QUERY]: async (call) => {
        const color = (call.body as { view: ViewSpec }).view.encodings.color?.field;
        if (color === "ping_2_4_ghz.data") await gate;
        return arrowResponse(points());
      },
    });
    const spec = addFieldToSpec(pathSpec(), "vesc1_current.data", "color");
    const { update } = show(spec);
    await waitFor(() => expect(seriesData("main")).toHaveLength(3));
    const bar = () => {
      const o = echarts.getInstanceByDom(screen.getByTestId("map2d-chart"))?.getOption();
      return (o?.visualMap as { text: string[] }[])[0]?.text[0];
    };
    expect(bar()).toBe("2 A");
    update(addFieldToSpec(spec, "ping_2_4_ghz.data", "color"));
    expect(bar()).toBe("2 A");
    act(() => release());
    await waitFor(() => expect(bar()).toBe("2 ms"));
  });

  it("names an overlay that cannot be loaded and keeps the map", async () => {
    mockFetch({
      [QUERY]: (call) =>
        (call.body as { view: ViewSpec }).view.encodings.x?.field.startsWith(
          "path_planner_set_goal",
        )
          ? apiErrorResponse(400, "unknown_field")
          : arrowResponse(points()),
    });
    show(defaults(ctx));
    expect(await screen.findByText(/could not load path_planner_set_goal/i)).toBeInTheDocument();
    expect(root()).toHaveAttribute("data-point-count", "3");
  });

  it("the image of a map has the notices in its text", async () => {
    serve(cells(), points({ "rde.downsampled": "true", "rde.total_rows": "90000" }));
    const spec = pathSpec();
    show(spec);
    const note = (await screen.findByText(/3 of 90000/)).textContent ?? "";
    const svg = await (await getViewHandle(spec.id)?.toSvg())?.text();
    const text = new DOMParser().parseFromString(svg ?? "", "image/svg+xml").documentElement
      .textContent;
    expect(text?.replace(/\s+/g, "")).toContain(note.replace(/\s+/g, ""));
  });

  it("a map that shows nothing gives no image", async () => {
    // no Y yet
    const spec = addFieldToSpec(emptyViewSpec("map2d"), "robot_pose.pose.position.x", "x");
    show(spec);
    expect(screen.getByTestId("empty-state")).toBeInTheDocument();
    await expect(getViewHandle(spec.id)?.toSvg()).rejects.toBeInstanceOf(NothingDrawnError);
    await expect(getViewHandle(spec.id)?.toPng()).rejects.toBeInstanceOf(NothingDrawnError);
  });

  it("exports the map as svg", async () => {
    serve(cells(), points());
    const spec = heatSpec();
    show(spec);
    await waitFor(() => expect(root()).toHaveAttribute("data-cell-count", "3"));
    const svg = await (await getViewHandle(spec.id)?.toSvg())?.text();
    expect(svg?.startsWith("<svg")).toBe(true);
  });
});
