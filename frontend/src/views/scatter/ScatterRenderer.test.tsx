import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Table } from "apache-arrow";
import * as echarts from "echarts/core";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { createQueryClient } from "../../data/queryClient";
import type { QueryRequest } from "../../model/generated/QueryRequest";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { sessionWindow } from "../../model/time";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { arrowResponse } from "../../test/arrow";
import { mockCanvas } from "../../test/canvas";
import { mockFetch } from "../../test/fetchMock";
import { at } from "../../test/fixtures/schema";
import { TEST_SCHEMA, makeTable } from "../common2d";
import { NothingDrawnError, getViewHandle } from "../viewHandles";
import { scatterType } from "./index";
import { ScatterRenderer } from "./ScatterRenderer";

const KEY = TEST_SCHEMA.session_key;
const QUERY = `POST /api/v1/sessions/${KEY}/query`;
const ctx = makeSchemaContext(TEST_SCHEMA);
const PING = "ping_2_4_ghz.data";
const CURRENT = "vesc1_current.data";
const STATE = "autonomy_manager_state.state";
const TEXT = "routerboard_base_link_2_4ghz.interface";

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
  mockCanvas(800, 400);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const points = (meta: Record<string, string> = {}) =>
  makeTable(
    {
      x: [5, 50],
      y: [10, 20],
      color: [null, null],
      size: [null, null],
      split: [null, null],
      t_ns: [BigInt(at(0)), BigInt(at(1))],
      segment: [0, 0],
    },
    {
      "rde.kind": "scatter",
      "rde.downsampled": "false",
      "rde.base_entry": "vesc1_current",
      "rde.rows_in_window": "2",
      "rde.rows_after_conditions": "2",
      "rde.unmatched_series": "[]",
      "rde.bucket_ns": "0",
      "rde.null_stamp_rows": "{}",
      ...meta,
    },
  );

const spec = addFieldToSpec(addFieldToSpec(emptyViewSpec("scatter"), PING, "x"), CURRENT, "y");

function show(s: ViewSpec, table: Table = points()) {
  const { calls } = mockFetch({ [QUERY]: () => arrowResponse(table) });
  const onChange = vi.fn<(next: ViewSpec) => void>();
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<ScatterRenderer spec={s} ctx={ctx} width={800} height={400} onChange={onChange} />, {
    wrapper,
  });
  return { calls, onChange };
}
const chartOf = () => echarts.getInstanceByDom(screen.getByTestId("scatter-chart"));

describe("ScatterRenderer", () => {
  it("draws the points of the result", async () => {
    show(spec);
    await waitFor(() => {
      const series = chartOf()?.getOption().series as { data: unknown[] }[] | undefined;
      expect(series?.[0]?.data).toHaveLength(2);
    });
  });

  it("shows the downsampled notice", async () => {
    show(spec, points({ "rde.downsampled": "true", "rde.total_rows": "90000" }));
    expect(await screen.findByText(/2 of 90000 points.*heatmap/i)).toBeInTheDocument();
  });

  it("says the topic is missing when a field is not in the session", () => {
    show(addFieldToSpec(spec, "vesc9_current.data", "x"));
    expect(screen.getByRole("status")).toHaveAttribute("data-reason", "topic_missing");
  });

  it("asks nothing without X or Y", () => {
    const { calls } = show(addFieldToSpec(emptyViewSpec("scatter"), PING, "x"));
    expect(screen.getByRole("status")).toHaveAttribute("data-reason", "no_fields");
    expect(calls).toHaveLength(0);
  });

  it("asks for cells without Split and Size, which cells cannot show", async () => {
    let s = addFieldToSpec(addFieldToSpec(spec, STATE, "split"), CURRENT, "size");
    s = { ...s, encodings: { ...s.encodings, x: { ...s.encodings.x!, bin: { width: 5 } } } };
    const { calls } = show(s);
    await waitFor(() => expect(calls).toHaveLength(1));
    const { view } = calls[0]?.body as QueryRequest;
    expect(view.encodings).toMatchObject({ split: null, size: null, x: { bin: { width: 5 } } });
    expect(await screen.findByText(/split and size/i)).toBeInTheDocument();
  });

  it("asks for the Tooltip fields of cells without Split and Size of the view", async () => {
    let s = addFieldToSpec(addFieldToSpec(spec, STATE, "split"), PING, "tooltip");
    s = { ...s, encodings: { ...s.encodings, x: { ...s.encodings.x!, bin: { width: 5 } } } };
    const { calls } = show(s);
    await waitFor(() => expect(calls).toHaveLength(2));
    for (const c of calls) {
      const { encodings } = (c.body as QueryRequest).view;
      expect(encodings).toMatchObject({ split: null, size: null });
    }
  });

  it("a click in the legend hides a split value and is kept in the style", async () => {
    const split = makeTable(
      {
        x: [5, 50],
        y: [10, 20],
        color: [null, null],
        size: [null, null],
        split: ["a", "b"],
        t_ns: [BigInt(at(0)), BigInt(at(1))],
        segment: [0, 0],
      },
      Object.fromEntries(points().schema.metadata),
    );
    const s = {
      ...addFieldToSpec(spec, STATE, "split"),
      style: { point_size: 9, hidden: ["old"] },
    };
    const { onChange } = show(s, split);
    await waitFor(() => expect(chartOf()?.getOption().series).toHaveLength(2));
    act(() => chartOf()?.dispatchAction({ type: "legendToggleSelect", name: "b" }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...s,
      style: { point_size: 9, hidden: ["old", "b"] },
    });
  });

  it("the image says what the notices on the screen say", async () => {
    show(spec, points({ "rde.downsampled": "true", "rde.total_rows": "90000" }));
    const note = (await screen.findByText(/2 of 90000 points/)).textContent ?? "";
    const svg = await (await getViewHandle(spec.id)?.toSvg())?.text();
    const text = new DOMParser().parseFromString(svg ?? "", "image/svg+xml").documentElement
      .textContent;
    expect(text?.replace(/\s+/g, "")).toContain(note.replace(/\s+/g, ""));
  });

  it("a view without a chart gives no image", async () => {
    const s = addFieldToSpec(emptyViewSpec("scatter"), PING, "x");
    show(s);
    await expect(getViewHandle(s.id)?.toPng()).rejects.toBeInstanceOf(NothingDrawnError);
  });

  it("exports the chart as svg", async () => {
    show(spec);
    await waitFor(() => expect(chartOf()?.getOption().series).toHaveLength(1));
    const blob = await getViewHandle(spec.id)?.toSvg();
    expect(await blob?.text()).toContain("<svg");
  });
});

describe("scatterType", () => {
  const shelf = (id: string) => scatterType.shelves.find((s) => s.id === id);

  it("accepts one X and one Y with a number behind them", () => {
    const of = (x: string, y: string) =>
      addFieldToSpec(addFieldToSpec(emptyViewSpec("scatter"), x, "x"), y, "y").encodings;
    expect(scatterType.accepts(of("@time", STATE), ctx)).toBe(true);
    expect(scatterType.accepts(of(PING, CURRENT), ctx)).toBe(true);
    expect(scatterType.accepts(of(TEXT, CURRENT), ctx)).toBe(false);
    const twoY = { ...spec.encodings, y: [...spec.encodings.y, ...spec.encodings.y] };
    expect(scatterType.accepts(twoY, ctx)).toBe(false);
    expect(scatterType.accepts(emptyViewSpec("scatter").encodings, ctx)).toBe(false);
  });

  it("refuses fields a shelf cannot show and says why", () => {
    const ok = (id: string, field: string) => shelf(id)?.accepts(field, ctx, spec);
    for (const f of ["@time", STATE, CURRENT]) expect(ok("x", f)).toBe(true);
    expect(ok("y", TEXT)).toBe("scatter.refuse.axis");
    expect(ok("color", TEXT)).toBe("scatter.refuse.color");
    expect(ok("size", STATE)).toBe("scatter.refuse.size");
    expect(ok("split", TEXT)).toBe(true);
    expect(ok("split", CURRENT)).toBe("scatter.refuse.split");
    expect(ok("split", "@time")).toBe("scatter.refuse.split");
  });
});

describe("ScatterInspector", () => {
  function inspect(s: ViewSpec) {
    const onChange = vi.fn<(next: ViewSpec) => void>();
    const { Inspector } = scatterType;
    render(<Inspector spec={s} ctx={ctx} onChange={onChange} />);
    return () => onChange.mock.lastCall?.[0];
  }

  it("has a binning section only with a bin, with the width of each axis", () => {
    const timed = addFieldToSpec(spec, "@time", "x");
    const binned: ViewSpec = {
      ...timed,
      encodings: { ...timed.encodings, x: { ...timed.encodings.x!, bin: { time_ns: 60e9 } } },
    };
    const changed = inspect(binned);
    const form = within(screen.getByTestId("scatter-binning"));
    const time = form.getByRole("combobox", { name: /time/i });
    expect(time).toHaveValue("60");
    fireEvent.change(time, { target: { value: "10" } });
    expect(changed()?.encodings.x?.bin).toEqual({ time_ns: 10e9 });
    fireEvent.change(form.getByRole("spinbutton"), { target: { value: "2.5" } });
    expect(changed()?.encodings.y[0]?.bin).toEqual({ width: 2.5 });
  });

  it("keeps the cells while a new width is typed", () => {
    const one: ViewSpec = {
      ...spec,
      encodings: { ...spec.encodings, x: { ...spec.encodings.x!, bin: { width: 5 } } },
    };
    const changed = inspect(one);
    const width = screen.getByRole("spinbutton", { name: new RegExp(PING) });
    fireEvent.change(width, { target: { value: "" } });
    expect(changed()).toBeUndefined();
    expect(width).toHaveValue(null);
    fireEvent.change(width, { target: { value: "20" } });
    expect(changed()?.encodings.x?.bin).toEqual({ width: 20 });
  });

  it("an empty width is automatic when the other axis has a bin", () => {
    const x = { ...spec.encodings.x!, bin: { width: 5 } };
    const y = [{ ...spec.encodings.y[0]!, bin: { width: 2 } }];
    const changed = inspect({ ...spec, encodings: { ...spec.encodings, x, y } });
    const width = screen.getByRole("spinbutton", { name: new RegExp(PING) });
    fireEvent.change(width, { target: { value: "" } });
    expect(changed()?.encodings.x?.bin).toBeNull();
  });

  it("hides the binning of points and sets the point size", () => {
    const changed = inspect(spec);
    expect(screen.queryByTestId("scatter-binning")).toBeNull();
    const size = screen.getByRole("spinbutton", { name: /point size/i });
    expect(size).toHaveValue(6);
    fireEvent.change(size, { target: { value: "0" } });
    expect(changed()).toBeUndefined();
    fireEvent.change(size, { target: { value: "8" } });
    expect(changed()?.style).toEqual({ point_size: 8 });
  });
});
