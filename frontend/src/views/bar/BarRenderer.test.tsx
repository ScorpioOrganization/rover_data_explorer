import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as echarts from "echarts/core";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { createQueryClient } from "../../data/queryClient";
import type { ExportRequest } from "../../model/generated/ExportRequest";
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
import { histogramType } from "../histogram";
import type { ViewType } from "../types";
import { getViewHandle } from "../viewHandles";
import { barType } from "./index";

const KEY = TEST_SCHEMA.session_key;
const QUERY = `POST /api/v1/sessions/${KEY}/query`;
const ctx = makeSchemaContext(TEST_SCHEMA);
const PING = "ping_2_4_ghz.data";
const CURRENT = "vesc1_current.data";
const STATE = "autonomy_manager_state.state";
const LINK = "routerboard_base_link_2_4ghz.link_up";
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

const bins = makeTable(
  {
    x0: [at(0), at(60)],
    x1: [at(60), at(120)],
    y0: [null, null],
    y1: [null, null],
    value: [10, 15],
    count: [120, 120],
    split: [null, null],
    label: [null, null],
  },
  {
    "rde.kind": "bar",
    "rde.downsampled": "false",
    "rde.base_entry": "vesc1_current",
    "rde.rows_in_window": "240",
    "rde.rows_after_conditions": "240",
    "rde.unmatched_series": "[]",
    "rde.bucket_ns": "0",
    "rde.null_stamp_rows": "{}",
    "rde.bins_raised": "true",
    "rde.bin_x": "60000000000",
    "rde.bin_y": "",
  },
);

const specOf = (kind: "bar" | "histogram", x: string | null, ...y: string[]) => {
  let spec = emptyViewSpec(kind);
  if (x) spec = addFieldToSpec(spec, x, "x");
  for (const f of y) spec = addFieldToSpec(spec, f, "y");
  return spec;
};

function show(type: ViewType<ViewSpec>, spec: ViewSpec) {
  const { calls } = mockFetch({ [QUERY]: () => arrowResponse(bins) });
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { Renderer } = type;
  render(<Renderer spec={spec} ctx={ctx} width={800} height={400} onChange={vi.fn()} />, {
    wrapper,
  });
  return { calls, view: () => (calls[0]?.body as QueryRequest).view.encodings };
}
const chartOf = (kind: string) => echarts.getInstanceByDom(screen.getByTestId(`${kind}-chart`));

describe("BarRenderer", () => {
  it("draws the bars of the result and says when the server enlarged the bins", async () => {
    const spec = specOf("bar", "@time", CURRENT);
    show(barType, spec);
    await waitFor(() => {
      const series = chartOf("bar")?.getOption().series as { data: unknown[] }[] | undefined;
      expect(series?.[0]?.data).toHaveLength(2);
    });
    expect(screen.getByText(/bins are 1 min:/i)).toBeInTheDocument();
    expect(await (await getViewHandle(spec.id)?.toSvg())?.text()).toContain("<svg");
  });

  it("is empty without X", () => {
    const { calls } = show(barType, specOf("bar", null, CURRENT));
    expect(screen.getByRole("status")).toHaveAttribute("data-reason", "no_fields");
    expect(calls).toHaveLength(0);
  });

  it("several Y fields leave Split out and say so", async () => {
    const spec = addFieldToSpec(specOf("bar", "@time", CURRENT, PING), STATE, "split");
    const { calls, view } = show(barType, spec);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(view()).toMatchObject({ split: null, y: [{ field: CURRENT }, { field: PING }] });
    expect(await screen.findByText(/split/i)).toBeInTheDocument();
  });

  it("asks for a field once, two bars of one field cannot be told apart", async () => {
    const spec = specOf("bar", "@time", CURRENT);
    const y = [spec.encodings.y[0]!, { ...spec.encodings.y[0]!, aggregate: "max" as const }];
    const { calls, view } = show(barType, { ...spec, encodings: { ...spec.encodings, y } });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(view().y).toHaveLength(1);
    expect(await screen.findByText(/once/i)).toBeInTheDocument();
  });

  it("reads each Tooltip field with a query of its own on the same bins", async () => {
    const { calls } = show(barType, addFieldToSpec(specOf("bar", STATE, CURRENT), PING, "tooltip"));
    await waitFor(() => expect(calls).toHaveLength(2));
    const views = calls.map((c) => (c.body as QueryRequest).view);
    const tip = views.find((v) => v.encodings.y[0]?.field === PING);
    expect(tip?.encodings).toMatchObject({ x: { field: STATE }, tooltip: [] });
    expect(tip?.align?.base).toBe("vesc1_current");
    // only there to keep the base topic in the query
    expect(tip?.encodings.size).toMatchObject({ field: CURRENT, aggregate: null, bin: null });
  });

  it("asks the Tooltip fields for the bins the server chose, once they are known", async () => {
    const spec = addFieldToSpec(specOf("bar", "@time", CURRENT), PING, "tooltip");
    expect(spec.encodings.x?.bin).toBeNull();
    const { calls } = show(barType, spec);
    await waitFor(() => expect(calls).toHaveLength(2));
    const [main, tip] = calls.map((c) => (c.body as QueryRequest).view.encodings);
    expect(main?.x?.bin).toBeNull();
    expect(tip?.x?.bin).toEqual({ time_ns: 60e9 });
  });

  it("exports the rows of the query it shows", async () => {
    const EXPORT = `POST /api/v1/sessions/${KEY}/export`;
    const { calls } = mockFetch({ [EXPORT]: () => new Response("x0\n") });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    URL.createObjectURL ??= () => "blob:test";
    URL.revokeObjectURL ??= () => {};
    const bar = addFieldToSpec(specOf("bar", "@time", CURRENT, PING), STATE, "split");
    const run = (type: ViewType<ViewSpec>, view: ViewSpec) =>
      type.exporters
        .find((e) => e.id === "csv")
        ?.run({
          spec: view,
          ctx,
          sessionKey: KEY,
          window: sessionWindow(TEST_SCHEMA.start_ns, TEST_SCHEMA.end_ns),
          conditions: [],
          pixelWidth: 800,
        });
    await run(barType, bar);
    await run(histogramType, specOf("histogram", CURRENT, PING));
    const asked = calls.map((c) => (c.body as ExportRequest).request.view.encodings);
    expect(asked[0]).toMatchObject({ split: null, y: [{ field: CURRENT }, { field: PING }] });
    expect(asked[1]).toMatchObject({ x: { field: CURRENT }, y: [] });
  });
});

describe("HistogramRenderer", () => {
  it("asks for the counts of X only", async () => {
    const spec = specOf("histogram", CURRENT, PING);
    const { calls, view } = show(histogramType, spec);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(view()).toMatchObject({ x: { field: CURRENT }, y: [] });
    await waitFor(() => expect(chartOf("histogram")?.getOption().series).toHaveLength(1));
  });
});

describe("the types", () => {
  const ok = (type: ViewType<ViewSpec>, id: string, field: string) =>
    type.shelves.find((s) => s.id === id)?.accepts(field, ctx, emptyViewSpec(type.kind));

  it("a bar takes any X, numbers on Y and a split of few values", () => {
    for (const x of ["@time", TEXT, STATE, CURRENT]) expect(ok(barType, "x", x)).toBe(true);
    expect(ok(barType, "y", STATE)).toBe(true);
    expect(ok(barType, "y", TEXT)).toBe("bar.refuse.y");
    expect(ok(barType, "split", CURRENT)).toBe("bar.refuse.split");
    expect(ok(barType, "tooltip", TEXT)).toBe("bar.refuse.value");
    const accepts = (s: ViewSpec) => barType.accepts(s.encodings, ctx);
    expect(accepts(specOf("bar", TEXT))).toBe(true);
    expect(accepts(specOf("bar", "@time", CURRENT, STATE))).toBe(true);
    expect(accepts(specOf("bar", "@time", TEXT))).toBe(false);
    expect(accepts(specOf("bar", null, CURRENT))).toBe(false);
  });

  it("a histogram takes one field with a number on X and nothing on Y", () => {
    expect(ok(histogramType, "x", LINK)).toBe(true);
    expect(ok(histogramType, "x", "@time")).toBe("histogram.refuse.x");
    expect(ok(histogramType, "x", TEXT)).toBe("histogram.refuse.x");
    const accepts = (s: ViewSpec) => histogramType.accepts(s.encodings, ctx);
    expect(accepts(specOf("histogram", STATE))).toBe(true);
    expect(accepts(specOf("histogram", STATE, CURRENT))).toBe(false);
    expect(accepts(specOf("histogram", null))).toBe(false);
  });
});

describe("the inspectors", () => {
  function inspect(type: ViewType<ViewSpec>, spec: ViewSpec) {
    const onChange = vi.fn<(next: ViewSpec) => void>();
    const { Inspector } = type;
    render(<Inspector spec={spec} ctx={ctx} onChange={onChange} />);
    return () => onChange.mock.lastCall?.[0];
  }

  it("a bar sets the bin of Time and stacks", () => {
    const changed = inspect(barType, specOf("bar", "@time", CURRENT));
    fireEvent.change(screen.getByRole("combobox", { name: /time/i }), { target: { value: "300" } });
    expect(changed()?.encodings.x?.bin).toEqual({ time_ns: 300e9 });
    fireEvent.click(screen.getByRole("switch", { name: /stack/i }));
    expect(changed()?.style).toEqual({ stack: true });
  });

  it("a histogram sets the bin width and shows percent; an enum has no bins", () => {
    const changed = inspect(histogramType, specOf("histogram", CURRENT));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "5" } });
    expect(changed()?.encodings.x?.bin).toEqual({ width: 5 });
    fireEvent.click(screen.getByRole("switch", { name: /percent/i }));
    expect(changed()?.style).toEqual({ normalize: true });
  });

  it("an enum has no bins to set", () => {
    inspect(histogramType, specOf("histogram", STATE));
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });
});
