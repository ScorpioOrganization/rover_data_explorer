import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../app/stores/sessionStore";
import { useTimeStore } from "../app/stores/timeStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { createQueryClient } from "../data/queryClient";
import i18n from "../i18n";
import type { Condition } from "../model/generated/Condition";
import { makeSchemaContext } from "../model/schemaContext";
import { sessionWindow } from "../model/time";
import { addFieldToSpec, emptyViewSpec } from "../model/viewSpec";
import { arrowResponse, arrowTable, f64, i64, u32, u64, utf8 } from "../test/arrow";
import { mockFetch, type FetchCall } from "../test/fetchMock";
import { S0, at, testSchema } from "../test/fixtures/schema";
import { AUTONOMY_STATE_LANE, useTimelineLanes } from "./lanes";
import "./register";
import { Timeline } from "./Timeline";

const KEY = testSchema.session_key;
const BASE = `/api/v1/sessions/${KEY}`;
const t = (k: string, o: Record<string, unknown> = {}) => i18n.t(k, o);

const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

beforeEach(() => {
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  localStorage.clear();
  useSessionStore.setState({ key: KEY, schema: testSchema, ctx: makeSchemaContext(testSchema) });
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) });
  // no playback frames run by themselves
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

function view(...fields: string[]) {
  let spec = emptyViewSpec();
  for (const f of fields) spec = addFieldToSpec(spec, f);
  useWorkspaceStore.getState().addView(spec);
}

interface EventRow {
  lane: string;
  t0: number;
  t1: number;
  label: string;
  value: number | null;
}

function eventsTable(rows: EventRow[], meta: Record<string, string> = {}) {
  return arrowTable(
    {
      lane: utf8(rows.map((r) => r.lane)),
      t0_ns: i64(rows.map((r) => r.t0)),
      t1_ns: i64(rows.map((r) => r.t1)),
      label: utf8(rows.map((r) => r.label)),
      value: i64(rows.map((r) => r.value)),
    },
    {
      "rde.kind": "events",
      "rde.truncated": "false",
      "rde.total_rows": String(rows.length),
      ...meta,
    },
  );
}

/** Availability of every requested entry and bin; covered from `covered(entry, bin)`. */
function availability(covered: (entry: string, bin: number) => number) {
  return (call: FetchCall) => {
    const entries = (call.query.get("entries") ?? "").split(",");
    const bins = Number(call.query.get("bins"));
    const rows = entries.flatMap((entry) =>
      Array.from({ length: bins }, (_, bin) => ({ entry, bin, c: covered(entry, bin) })),
    );
    return arrowResponse(
      arrowTable({
        entry: utf8(rows.map((r) => r.entry)),
        bin: u32(rows.map((r) => r.bin)),
        count: u64(rows.map((r) => (r.c > 0 ? 1 : 0))),
        covered: f64(rows.map((r) => r.c)),
      }),
    );
  };
}

function routes(
  opts: {
    events?: EventRow[];
    eventsMeta?: Record<string, string>;
    covered?: (entry: string, bin: number) => number;
  } = {},
) {
  return mockFetch({
    [`GET ${BASE}/availability`]: availability(opts.covered ?? (() => 1)),
    [`GET ${BASE}/timeline-events`]: () =>
      arrowResponse(eventsTable(opts.events ?? [], opts.eventsMeta)),
    [`POST ${BASE}/conditions`]: (call) => {
      const body = call.body as { conditions: Condition[] };
      return Response.json([
        ...body.conditions.map((c) => ({
          id: c.id,
          intervals: [{ t0_ns: at(10), t1_ns: at(20) }],
        })),
        { id: "@keep", intervals: [{ t0_ns: at(0), t1_ns: at(300) }] },
        { id: "@highlight", intervals: [{ t0_ns: at(10), t1_ns: at(20) }] },
      ]);
    },
  });
}

function renderTimeline() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <Timeline />
    </QueryClientProvider>,
  );
}

const STATE_ROWS: EventRow[] = [
  { lane: AUTONOMY_STATE_LANE, t0: at(10), t1: at(200), label: "EXECUTE", value: 1 },
  { lane: AUTONOMY_STATE_LANE, t0: at(200), t1: at(201), label: "HALT", value: 2 },
  { lane: "counter:errors_counter.data", t0: at(5), t1: at(5), label: "+1", value: 1 },
  { lane: "counter:warnings_counter.data", t0: at(50), t1: at(50), label: "+2", value: 2 },
];

describe("Timeline", () => {
  it("shows availability rows for topics of open views only", async () => {
    view("vesc1_current.data", "robot_pose.pose.position.x");
    view("vesc1_current.data", "no_such_topic.data");
    const { calls } = routes();
    renderTimeline();
    await waitFor(() => expect(screen.getByTestId("availability-row-robot_pose")).toBeVisible());
    expect(screen.getByTestId("availability-row-vesc1_current")).toBeVisible();
    expect(screen.queryByTestId("availability-row-vesc1_temperature")).toBeNull();
    expect(screen.queryByTestId("availability-row-no_such_topic")).toBeNull();
    const call = calls.find((c) => c.path.endsWith("/availability"));
    expect(call?.query.get("entries")).toBe("vesc1_current,robot_pose");
    expect(Number(call?.query.get("t0"))).toBe(S0);
    // 1000 px without layout (jsdom): one bin per 2 px
    expect(call?.query.get("bins")).toBe("500");
  });

  it("hides the availability lane without open views", async () => {
    routes();
    renderTimeline();
    await waitFor(() => expect(screen.getByTestId("timeline-axis")).toBeInTheDocument());
    expect(screen.queryByText(t("timeline.lane.availability"))).toBeNull();
  });

  it("draws gaps where covered is 0", async () => {
    view("vesc1_current.data");
    routes({ covered: (_, bin) => (bin >= 100 && bin < 200 ? 0 : bin === 300 ? 0.5 : 1) });
    renderTimeline();
    const row = await screen.findByTestId("availability-row-vesc1_current");
    await waitFor(() => expect(row.querySelectorAll("rect[data-bins]").length).toBeGreaterThan(0));
    const runs = [...row.querySelectorAll("rect[data-bins]")].map((r) =>
      r.getAttribute("data-bins"),
    );
    expect(runs).toEqual(["0-99", "200-299", "300-300", "301-499"]);
    const half = row.querySelector('rect[data-bins="300-300"]');
    expect(half?.getAttribute("fill-opacity")).toBe("0.5");
  });

  it("places bins by the requested bin count", async () => {
    view("vesc1_current.data");
    // an answer without the last 250 of 500 bins: the first 250 still span half the axis
    mockFetch({
      [`GET ${BASE}/availability`]: () =>
        arrowResponse(
          arrowTable({
            entry: utf8(Array.from({ length: 250 }, () => "vesc1_current")),
            bin: u32(Array.from({ length: 250 }, (_, i) => i)),
            count: u64(Array.from({ length: 250 }, () => 1)),
            covered: f64(Array.from({ length: 250 }, () => 1)),
          }),
        ),
      [`GET ${BASE}/timeline-events`]: () => arrowResponse(eventsTable([])),
    });
    renderTimeline();
    const row = await screen.findByTestId("availability-row-vesc1_current");
    await waitFor(() => expect(row.querySelector('rect[data-bins="0-249"]')).not.toBeNull());
    const run = row.querySelector('rect[data-bins="0-249"]');
    expect(Number(run?.getAttribute("width"))).toBeCloseTo(500, 3);
  });

  it("draws autonomy state bands and error and warning markers", async () => {
    routes({ events: STATE_ROWS });
    renderTimeline();
    const band = await screen.findByTestId("state-band-0");
    expect(band.getAttribute("data-value")).toBe("1");
    // labels drawn on the bands (each band also has its label as a hover title); the HALT band,
    // 1 s at 1000 px over 600 s, is too narrow for one
    const lane = screen.getByTestId("timeline-lane-autonomy");
    expect([...lane.querySelectorAll("text")].map((e) => e.textContent)).toEqual(["EXECUTE"]);
    expect(band.querySelector("title")?.textContent).toBe("EXECUTE");
    const markers = screen.getAllByTestId(/^marker-/);
    expect(markers.map((m) => m.getAttribute("data-kind"))).toEqual(["error", "warn"]);
  });

  it("names the topics of the data lane beside their bars, not over them", async () => {
    routes({});
    view("vesc1_current.data", "robot_pose.position.x");
    renderTimeline();
    const row = await screen.findByTestId("availability-row-vesc1_current");
    expect(row.querySelector("text")).toBeNull();
    expect(row.querySelector("title")?.textContent).toBe("vesc1_current");
    const names = screen.getAllByTestId("timeline-row-name");
    expect(names.map((e) => [e.textContent, e.title])).toEqual([
      ["vesc1_current", "vesc1_current"],
      ["robot_pose", "robot_pose"],
    ]);
  });

  it("names the list element of a counter marker", async () => {
    const lane = "counter:rover_can_driver_devices_status.data[].restart_counter@mast";
    routes({ events: [{ lane, t0: at(426), t1: at(426), label: "+1", value: 1 }] });
    renderTimeline();
    const marker = await screen.findByTestId("marker-0");
    expect(marker.getAttribute("data-kind")).toBe("other");
    expect(marker.querySelector("title")?.textContent).toBe("restart_counter (mast) +1");
  });

  it("hides the autonomy lane when the session has no such lane", async () => {
    routes({ events: STATE_ROWS.slice(2) });
    renderTimeline();
    await screen.findAllByTestId(/^marker-/);
    expect(screen.queryByTestId("timeline-lane-autonomy")).toBeNull();
    expect(screen.getByTestId("timeline-lane-markers")).toBeVisible();
  });

  it("says so when the server left events out", async () => {
    routes({
      events: STATE_ROWS,
      eventsMeta: { "rde.truncated": "true", "rde.total_rows": "9000" },
    });
    renderTimeline();
    expect(
      await screen.findByText(t("timeline.truncated", { shown: 4, total: 9000 })),
    ).toBeVisible();
  });

  it("shows conditions: kept time, highlight and one row per condition", async () => {
    useWorkspaceStore.setState({
      conditions: [
        {
          id: "c1",
          expr: { type: "compare", field: "autonomy_manager_state.state", op: "==", value: "HALT" },
          min_duration_s: null,
          mode: "only",
          enabled: true,
        },
      ],
    });
    routes();
    renderTimeline();
    const lane = await screen.findByTestId("timeline-lane-conditions");
    await waitFor(() => expect(within(lane).getByTestId("condition-row-c1")).toBeInTheDocument());
    // the complement of @keep [0, 300) is [300, 600)
    const dropped = within(lane).getAllByTestId("condition-dropped");
    expect(dropped).toHaveLength(1);
    expect(Number(dropped[0]?.getAttribute("x"))).toBeCloseTo(500, 3);
    expect(within(lane).getAllByTestId("condition-highlight")).toHaveLength(1);
  });

  it("Space toggles play and arrows step", async () => {
    routes();
    renderTimeline();
    await screen.findByTestId("timeline-axis");
    fireEvent.keyDown(document.body, { key: " ", code: "Space" });
    expect(useTimeStore.getState().playing).toBe(true);
    fireEvent.keyDown(document.body, { key: " ", code: "Space" });
    expect(useTimeStore.getState().playing).toBe(false);
    // Space on the focused play button is the button's own click, not the shortcut
    const button = screen.getByRole("button", { name: t("timeline.play") });
    button.focus();
    fireEvent.keyDown(button, { key: " ", code: "Space" });
    expect(useTimeStore.getState().playing).toBe(false);
    fireEvent.click(button);
    expect(useTimeStore.getState().playing).toBe(true);
    act(() => useTimeStore.getState().pause());
    // no playhead yet: a step starts at the window start, 1/100 of the 600 s window
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(Math.abs((useTimeStore.getState().playheadNs ?? 0) - at(6))).toBeLessThanOrEqual(1000);
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    expect(Math.abs((useTimeStore.getState().playheadNs ?? 0) - S0)).toBeLessThanOrEqual(1000);
  });

  it("leaves Space and arrows to a focused tree, list or menu and to handled keys", async () => {
    routes();
    render(
      <QueryClientProvider client={createQueryClient()}>
        <div role="tree">
          <div role="treeitem" tabIndex={0} aria-selected="false" data-testid="item" />
        </div>
        <ul role="listbox">
          <li role="option" tabIndex={0} aria-selected="false" data-testid="option" />
        </ul>
        <div role="menu">
          <div role="menuitem" tabIndex={0} data-testid="menuitem" />
        </div>
        <div tabIndex={0} data-testid="handled" onKeyDown={(e) => e.preventDefault()} />
        <Timeline />
      </QueryClientProvider>,
    );
    await screen.findByTestId("timeline-axis");
    for (const id of ["item", "option", "menuitem", "handled"]) {
      const el = screen.getByTestId(id);
      el.focus();
      fireEvent.keyDown(el, { key: " ", code: "Space" });
      fireEvent.keyDown(el, { key: "ArrowRight" });
      fireEvent.keyDown(el, { key: "ArrowLeft" });
      expect(useTimeStore.getState().playing, id).toBe(false);
      expect(useTimeStore.getState().playheadNs, id).toBeNull();
    }
  });

  it("resets the window once per double click", async () => {
    routes();
    renderTimeline();
    act(() => useTimeStore.getState().setWindow({ t0_ns: at(100), t1_ns: at(200) }));
    let resets = 0;
    const unsubscribe = useTimeStore.subscribe((s, prev) => {
      if (s.window !== prev.window) resets += 1;
    });
    fireEvent.doubleClick(await screen.findByTestId("timeline-brush"));
    unsubscribe();
    expect(resets).toBe(1);
    expect(useTimeStore.getState().window).toEqual({ t0_ns: S0, t1_ns: at(600) });
  });

  it("keeps the axis mode and sets UTC from the bar", async () => {
    routes();
    const { unmount } = renderTimeline();
    const relative = await screen.findByRole("switch", { name: t("timeline.sinceStart") });
    fireEvent.click(relative);
    expect(localStorage.getItem("rde.timeline.mode")).toBe("relative");
    expect(within(screen.getByTestId("timeline-axis")).getByText("T+00:02:00")).toBeVisible();
    unmount();
    renderTimeline();
    expect(screen.getByRole("switch", { name: t("timeline.sinceStart") })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("switch", { name: t("timeline.utc") }));
    expect(useTimeStore.getState().utc).toBe(true);
  });

  it("the Since start switch sets the store's time mode", async () => {
    routes();
    renderTimeline();
    const sinceStart = await screen.findByRole("switch", { name: t("timeline.sinceStart") });
    fireEvent.click(sinceStart);
    expect(useTimeStore.getState().timeMode).toBe("since_start");
    fireEvent.click(sinceStart);
    expect(useTimeStore.getState().timeMode).toBe("clock");
    // the store drives the switch: a change elsewhere shows here
    act(() => useTimeStore.getState().setTimeMode("since_start"));
    expect(sinceStart).toHaveAttribute("aria-checked", "true");
  });

  it("counts since start from the recorded start, not the widened session", async () => {
    routes();
    // a start that is not a multiple of 512 ns, opened as WorkspaceScreen does
    const start = S0 + 768;
    const schema = { ...testSchema, start_ns: start, end_ns: start + 600e9 };
    useSessionStore.setState({ schema, ctx: makeSchemaContext(schema) });
    useTimeStore.getState().init(sessionWindow(start, start + 600e9));
    useTimeStore.getState().setTimeMode("since_start");
    // 256 ns before the recorded start, inside the widened session
    act(() => useTimeStore.getState().setPlayhead(start - 256));
    renderTimeline();
    expect(await screen.findByTitle(t("timeline.playhead"))).toHaveTextContent("T-00:00:00");
    act(() => useTimeStore.getState().setPlayhead(start));
    expect(screen.getByTitle(t("timeline.playhead"))).toHaveTextContent("T+00:00:00");
    expect(within(screen.getByTestId("timeline-axis")).getByText("T+00:02:00")).toBeVisible();
  });

  it("drags the playhead and resets the window on a double click", async () => {
    routes({ events: STATE_ROWS });
    act(() => {
      useTimeStore.getState().setWindow({ t0_ns: at(100), t1_ns: at(200) });
      useTimeStore.getState().setPlayhead(at(150));
    });
    renderTimeline();
    const handle = (await screen.findByTestId("timeline-playhead")).querySelector("path");
    // 1000 px over 600 s: px 500 is 300 s
    fireEvent.pointerDown(handle as Element, { clientX: 250, button: 0 });
    fireEvent.pointerMove(window, { clientX: 500 });
    fireEvent.pointerUp(window, { clientX: 500 });
    expect(Math.abs((useTimeStore.getState().playheadNs ?? 0) - at(300))).toBeLessThanOrEqual(1000);
    // the press on the handle is not a brush drag: the window stays
    expect(useTimeStore.getState().window).toEqual({ t0_ns: at(100), t1_ns: at(200) });
    fireEvent.doubleClick(await screen.findByTestId("state-band-0"));
    expect(useTimeStore.getState().window).toEqual({ t0_ns: S0, t1_ns: at(600) });
  });

  it("resets the window on a double click on the playhead", async () => {
    routes({ events: STATE_ROWS });
    act(() => {
      useTimeStore.getState().setWindow({ t0_ns: at(100), t1_ns: at(200) });
      useTimeStore.getState().setPlayhead(at(150));
    });
    renderTimeline();
    const handle = (await screen.findByTestId("timeline-playhead")).querySelector("path");
    fireEvent.doubleClick(handle as Element);
    expect(useTimeStore.getState().window).toEqual({ t0_ns: S0, t1_ns: at(600) });
  });

  it("leaves order 50 free for the voxel lane", () => {
    const { result } = renderHook(() => useTimelineLanes());
    const orders = result.current.map((l) => l.order);
    expect(orders).toEqual([10, 20, 30, 40]);
    expect(orders).not.toContain(50);
  });
});
