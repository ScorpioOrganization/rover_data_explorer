import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { createQueryClient } from "../../data/queryClient";
import i18n from "../../i18n";
import type { RecordTree } from "../../model/generated/RecordTree";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { formatClock } from "../../model/time";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { arrowResponse, arrowTable, f64, i64, u32, u64, utf8 } from "../../test/arrow";
import { mockFetch } from "../../test/fetchMock";
import { S0, at, testSchema } from "../../test/fixtures/schema";
import { TableRenderer } from "./Renderer";

const KEY = testSchema.session_key;
const QUERY = `POST /api/v1/sessions/${KEY}/query`;
const RECORD = `GET /api/v1/sessions/${KEY}/record`;
const ctx = makeSchemaContext(testSchema);
const session = { t0_ns: S0, t1_ns: at(600) };
const WIDTH = 800;
const HEIGHT = 400;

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
  useTimeStore.getState().setUtc(true);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDTH);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(HEIGHT);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const meta = (n: number, extra: Record<string, string> = {}) => ({
  "rde.kind": "table",
  "rde.downsampled": "false",
  "rde.base_entry": "robot_pose",
  "rde.rows_in_window": String(n),
  "rde.rows_after_conditions": String(n),
  "rde.unmatched_series": "[]",
  "rde.bucket_ns": "0",
  "rde.truncated": "false",
  "rde.total_rows": String(n),
  ...extra,
});

/** n rows of robot_pose at 100 s + i / 10 s: x = i, y = n - i, row = 1000 + i. */
function poseResult(n: number, extra: Record<string, string> = {}) {
  const idx = Array.from({ length: n }, (_, i) => i);
  return arrowTable(
    {
      t_ns: i64(idx.map((i) => at(100 + i / 10))),
      stamp_ns: i64(idx.map((i) => at(100 + i / 10) - 5_000_000)),
      row: u64(idx.map((i) => 1000 + i)),
      "pose.position.x": f64(idx.map((i) => i)),
      "pose.position.y": f64(idx.map((i) => n - i)),
    },
    meta(n, extra),
  );
}

const poseSpec = (): ViewSpec => {
  let spec = emptyViewSpec("table");
  spec = addFieldToSpec(spec, "robot_pose.pose.position.x", "y");
  return addFieldToSpec(spec, "robot_pose.pose.position.y", "y");
};

/** Renders the table with its spec kept in state, as the workspace does. */
function show(start: ViewSpec) {
  const client = createQueryClient();
  const onChange = vi.fn<(next: ViewSpec) => void>();
  let current = start;
  function Harness() {
    const [spec, setSpec] = useState(start);
    current = spec;
    return (
      <TableRenderer
        spec={spec}
        ctx={ctx}
        width={WIDTH}
        height={HEIGHT}
        onChange={(next) => {
          onChange(next);
          setSpec(next);
        }}
      />
    );
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = render(<Harness />, { wrapper });
  return { ...view, onChange, spec: () => current };
}

const bodyRows = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-table-row]")];
/** Row `i` of the body; fails when it is not drawn. */
function bodyRow(c: HTMLElement, i: number): HTMLElement {
  const row = bodyRows(c)[i];
  if (!row) throw new Error(`row ${i} is not drawn`);
  return row;
}
const xValues = (c: HTMLElement) =>
  bodyRows(c).map((r) => within(r).getAllByRole("gridcell")[2]?.textContent);

describe("Renderer", () => {
  it("shows the empty state when no fields are on the shelves", () => {
    const { calls } = mockFetch({});
    show(emptyViewSpec("table"));
    expect(screen.getByText("Drag fields from the data tree onto X, Y, Color")).toBeInTheDocument();
    expect(screen.queryByRole("grid")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("renders only visible rows", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(poseResult(10_000)) });
    const { container } = show(poseSpec());
    await waitFor(() => expect(bodyRows(container).length).toBeGreaterThan(0));
    expect(bodyRows(container).length).toBeLessThan(100);
    // headers: time, stamp, then the data columns
    const headers = screen.getAllByRole("columnheader").map((h) => h.dataset.column);
    expect(headers).toEqual(["t_ns", "stamp_ns", "pose.position.x", "pose.position.y"]);
    const first = within(bodyRow(container, 0)).getAllByRole("gridcell");
    expect(first[0]?.textContent).toBe(formatClock(at(100), true, 1e6));
    expect(first[2]?.textContent).toBe("0.000000");
  });

  it("sorts and filters and keeps both in style", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(poseResult(10)) });
    const { container, spec } = show(poseSpec());
    await waitFor(() => expect(bodyRows(container)).toHaveLength(10));

    fireEvent.click(screen.getByRole("button", { name: /pose\.position\.y/ }));
    expect(spec().style.sort).toEqual({ column: "pose.position.y", desc: false });
    // y = 10 - x ascending: x from 9 down to 0
    expect(xValues(container)[0]).toBe("9.000000");
    fireEvent.click(screen.getByRole("button", { name: /pose\.position\.y/ }));
    expect(spec().style.sort).toEqual({ column: "pose.position.y", desc: true });
    expect(xValues(container)[0]).toBe("0.000000");
    fireEvent.click(screen.getByRole("button", { name: /pose\.position\.y/ }));
    expect(spec().style.sort).toBeUndefined();

    const filter = screen.getByRole("textbox", { name: "Filter pose.position.x" });
    fireEvent.change(filter, { target: { value: "<3" } });
    expect(spec().style.filters).toEqual({ "pose.position.x": "<3" });
    expect(xValues(container)).toEqual(["0.000000", "1.000000", "2.000000"]);

    fireEvent.change(filter, { target: { value: "<abc" } });
    expect(filter).toHaveAttribute("aria-invalid", "true");
    expect(bodyRows(container)).toHaveLength(10);

    fireEvent.change(filter, { target: { value: "" } });
    expect(spec().style.filters).toEqual({});
  });

  it("applies the sort and filters of a saved style", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(poseResult(10)) });
    const spec = {
      ...poseSpec(),
      style: {
        sort: { column: "pose.position.x", desc: true },
        filters: { "pose.position.y": "1..3" },
      },
    };
    const { container } = show(spec);
    await waitFor(() => expect(bodyRows(container)).toHaveLength(3));
    expect(xValues(container)).toEqual(["9.000000", "8.000000", "7.000000"]);
    expect(screen.getByRole("columnheader", { name: /pose\.position\.x/ })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
  });

  it("with Y fields the Y shelf is the column list: style.columns is ignored", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(poseResult(10)) });
    // columns chosen before pose.position.y was added to Y
    const spec = { ...poseSpec(), style: { columns: ["pose.position.x"] } };
    const { container } = show(spec);
    await waitFor(() => expect(bodyRows(container)).toHaveLength(10));
    const headers = screen.getAllByRole("columnheader").map((h) => h.dataset.column);
    expect(headers).toEqual(["t_ns", "stamp_ns", "pose.position.x", "pose.position.y"]);
  });

  it("without Y fields style.columns picks and orders the columns of the topic", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(poseResult(10)) });
    // a spec from a file: no Y, the topic comes from another shelf
    const base = addFieldToSpec(emptyViewSpec("table"), "robot_pose.pose.position.x", "tooltip");
    const spec = { ...base, style: { columns: ["pose.position.y", "pose.position.x"] } };
    const { container } = show(spec);
    await waitFor(() => expect(bodyRows(container)).toHaveLength(10));
    const headers = screen.getAllByRole("columnheader").map((h) => h.dataset.column);
    expect(headers).toEqual(["t_ns", "stamp_ns", "pose.position.y", "pose.position.x"]);
  });

  it("shows the truncated banner", async () => {
    mockFetch({
      [QUERY]: () =>
        arrowResponse(poseResult(10, { "rde.truncated": "true", "rde.total_rows": "250000" })),
    });
    show(poseSpec());
    expect(await screen.findByText(/Showing 10 of 250,000 rows/)).toBeInTheDocument();
    expect(screen.getByText(/Narrow the time window/)).toBeInTheDocument();
  });

  it("writes the truncation numbers in the locale of the UI", async () => {
    const language = i18n.language;
    i18n.language = "de";
    try {
      mockFetch({
        [QUERY]: () =>
          arrowResponse(poseResult(10, { "rde.truncated": "true", "rde.total_rows": "250000" })),
      });
      show(poseSpec());
      expect(await screen.findByText(/Showing 10 of 250\.000 rows/)).toBeInTheDocument();
    } finally {
      i18n.language = language;
    }
  });

  it("writes enum cells with label and number", async () => {
    mockFetch({
      [QUERY]: () =>
        arrowResponse(
          arrowTable(
            {
              t_ns: i64([at(110), at(120)]),
              stamp_ns: i64([null, null]),
              row: u64([0, 1]),
              // enums are Int64 (DuckDB BIGINT) in a query result
              state: i64([2, 9]),
            },
            meta(2, { "rde.base_entry": "autonomy_manager_state" }),
          ),
        ),
    });
    const spec = addFieldToSpec(emptyViewSpec("table"), "autonomy_manager_state.state", "y");
    const { container } = show(spec);
    await waitFor(() => expect(bodyRows(container)).toHaveLength(2));
    // the topic has no header stamps: no stamp column
    const headers = screen.getAllByRole("columnheader").map((h) => h.dataset.column);
    expect(headers).toEqual(["t_ns", "state"]);
    const cells = bodyRows(container).map(
      (r) => within(r).getAllByRole("gridcell")[1]?.textContent,
    );
    expect(cells).toEqual(["HALT (2)", "9"]);
  });

  it("row hover sets hoverNs and the row at the playhead is marked", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(poseResult(10)) });
    const { container } = show(poseSpec());
    await waitFor(() => expect(bodyRows(container)).toHaveLength(10));
    fireEvent.mouseEnter(bodyRow(container, 2));
    expect(useTimeStore.getState().hoverNs).toBe(at(100.2));
    fireEvent.mouseLeave(bodyRow(container, 2));
    expect(useTimeStore.getState().hoverNs).toBeNull();

    act(() => useTimeStore.getState().setPlayhead(at(100.44)));
    const marked = bodyRows(container).filter((r) => r.dataset.playhead === "true");
    expect(marked).toHaveLength(1);
    expect(within(marked[0] as HTMLElement).getAllByRole("gridcell")[2]?.textContent).toBe(
      "4.000000",
    );
  });

  it("click opens the drawer with the record tree", async () => {
    const tree: RecordTree = {
      entry: "robot_pose",
      row: 1003,
      t_ns: at(100.3),
      stamp_ns: null,
      format: "rdm-yaml-v3",
      value: { pose: { position: { x: 3, y: 7, z: 0 } } },
    };
    const { calls } = mockFetch({
      [QUERY]: () => arrowResponse(poseResult(10)),
      [RECORD]: () => Response.json(tree),
    });
    const { container } = show(poseSpec());
    await waitFor(() => expect(bodyRows(container)).toHaveLength(10));

    fireEvent.click(bodyRow(container, 3));
    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByText("x: 3.000000");
    expect(within(drawer).getByText("position:")).toBeInTheDocument();
    const call = calls.find((c) => c.path.endsWith("/record"));
    expect(call?.query.get("entry")).toBe("robot_pose");
    expect(call?.query.get("row")).toBe("1003");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows the error text when the record cannot be read", async () => {
    mockFetch({
      [QUERY]: () => arrowResponse(poseResult(10)),
      [RECORD]: () => Response.json({ error: { code: "stale", message: "x" } }, { status: 409 }),
    });
    const { container } = show(poseSpec());
    await waitFor(() => expect(bodyRows(container)).toHaveLength(10));
    fireEvent.click(bodyRow(container, 0));
    const drawer = await screen.findByRole("dialog");
    const alert = await within(drawer).findByRole("alert");
    // the catalog text of the code, never the server's message
    expect(alert.textContent).toBe(i18n.t("errors.stale"));
    expect(alert.textContent).not.toContain("x");
  });

  it("sorts NaN values last in both directions", async () => {
    const x = [2, Number.NaN, 0, Number.NaN, 1];
    mockFetch({
      [QUERY]: () =>
        arrowResponse(
          arrowTable(
            {
              t_ns: i64(x.map((_, i) => at(100 + i))),
              stamp_ns: i64(x.map(() => null)),
              row: u64(x.map((_, i) => i)),
              "pose.position.x": f64(x),
            },
            meta(x.length),
          ),
        ),
    });
    const spec = addFieldToSpec(emptyViewSpec("table"), "robot_pose.pose.position.x", "y");
    const sorted = { ...spec, style: { sort: { column: "pose.position.x", desc: false } } };
    const { container, unmount } = show(sorted);
    await waitFor(() => expect(bodyRows(container)).toHaveLength(5));
    expect(xValues(container)).toEqual(["0.000000", "1.000000", "2.000000", "nan", "nan"]);
    unmount();
    const desc = { ...spec, style: { sort: { column: "pose.position.x", desc: true } } };
    const again = show(desc);
    await waitFor(() => expect(bodyRows(again.container)).toHaveLength(5));
    expect(xValues(again.container)).toEqual(["2.000000", "1.000000", "0.000000", "nan", "nan"]);
  });

  it("is one tab stop: arrow keys move the active row, Enter and Space open it", async () => {
    const { calls } = mockFetch({
      [QUERY]: () => arrowResponse(poseResult(10)),
      [RECORD]: () => Response.json({ error: { code: "stale", message: "x" } }, { status: 409 }),
    });
    const { container } = show(poseSpec());
    await waitFor(() => expect(bodyRows(container)).toHaveLength(10));
    const grid = screen.getByRole("grid");
    expect(grid).toHaveAttribute("tabindex", "0");
    expect(grid).toHaveAttribute("aria-rowcount", "11");
    expect(bodyRows(container).every((r) => r.getAttribute("tabindex") !== "0")).toBe(true);
    expect(bodyRows(container).map((r) => r.getAttribute("aria-rowindex"))[0]).toBe("2");

    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "ArrowUp" });
    const active = bodyRow(container, 1);
    expect(active).toHaveAttribute("aria-selected", "true");
    expect(grid).toHaveAttribute("aria-activedescendant", active.id);

    fireEvent.keyDown(grid, { key: "Enter" });
    await screen.findByRole("dialog");
    expect(calls.filter((c) => c.path.endsWith("/record")).map((c) => c.query.get("row"))).toEqual([
      "1001",
    ]);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.keyDown(grid, { key: "End" });
    fireEvent.keyDown(grid, { key: " " });
    await screen.findByRole("dialog");
    expect(calls.filter((c) => c.path.endsWith("/record")).map((c) => c.query.get("row"))).toEqual([
      "1001",
      "1009",
    ]);
    // keys typed into a filter input do not move the rows
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Filter pose.position.x" }), {
      key: "Home",
    });
    expect(bodyRow(container, 9)).toHaveAttribute("aria-selected", "true");
  });

  it("follows the UTC switch", async () => {
    const tz = process.env.TZ;
    process.env.TZ = "Asia/Kolkata"; // UTC+05:30, so local and UTC clocks differ
    try {
      mockFetch({ [QUERY]: () => arrowResponse(poseResult(3)) });
      const { container } = show(poseSpec());
      await waitFor(() => expect(bodyRows(container)).toHaveLength(3));
      const time = () => within(bodyRow(container, 0)).getAllByRole("gridcell")[0]?.textContent;
      expect(time()).toBe(formatClock(at(100), true, 1e6));
      act(() => useTimeStore.getState().setUtc(false));
      expect(time()).toBe(formatClock(at(100), false, 1e6));
      expect(time()).not.toBe(formatClock(at(100), true, 1e6));
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it("time columns follow the mode", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(poseResult(3)) });
    const { container } = show(poseSpec());
    await waitFor(() => expect(bodyRows(container)).toHaveLength(3));
    const cells = (i: number) =>
      within(bodyRow(container, i))
        .getAllByRole("gridcell")
        .slice(0, 2)
        .map((c) => c.textContent);
    expect(cells(1)).toEqual([
      formatClock(at(100.1), true, 1e6),
      formatClock(at(100.1) - 5_000_000, true, 1e6),
    ]);
    // since start with milliseconds: rows 100 ms apart stay apart
    act(() => useTimeStore.getState().setTimeMode("since_start"));
    expect(cells(1)).toEqual(["T+00:01:40.100", "T+00:01:40.095"]);
    expect(cells(2)[0]).toBe("T+00:01:40.200");
    act(() => useTimeStore.getState().setTimeMode("clock"));
    expect(cells(1)[0]).toBe(formatClock(at(100.1), true, 1e6));
  });

  it("the record drawer follows the mode", async () => {
    const tree: RecordTree = {
      entry: "robot_pose",
      row: 1003,
      t_ns: at(100.3),
      stamp_ns: at(100.3) - 5_000_000,
      format: "rdm-yaml-v3",
      value: { pose: { position: { x: 3, y: 7, z: 0 } } },
    };
    mockFetch({
      [QUERY]: () => arrowResponse(poseResult(10)),
      [RECORD]: () => Response.json(tree),
    });
    act(() => useTimeStore.getState().setTimeMode("since_start"));
    const { container } = show(poseSpec());
    await waitFor(() => expect(bodyRows(container)).toHaveLength(10));
    fireEvent.click(bodyRow(container, 3));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/T\+00:01:40\.300/)).toBeInTheDocument();
    expect(within(drawer).getByText(/T\+00:01:40\.295/)).toBeInTheDocument();
    act(() => useTimeStore.getState().setTimeMode("clock"));
    expect(within(drawer).getByText(/2023-11-14 22:15:00\.300/)).toBeInTheDocument();
  });

  it("shows a child table with its element index and opens the parent record", async () => {
    const { calls } = mockFetch({
      [QUERY]: () =>
        arrowResponse(
          arrowTable(
            {
              t_ns: i64([at(110), at(110), at(111)]),
              parent_row: u64([7, 7, 8]),
              idx: u32([0, 1, 0]),
              device_name: utf8(["vesc1", "vesc2", "vesc1"]),
            },
            meta(3, { "rde.base_entry": "rover_can_driver_devices_status" }),
          ),
        ),
      [RECORD]: () => Response.json({ error: { code: "stale", message: "x" } }, { status: 409 }),
    });
    const spec = addFieldToSpec(
      emptyViewSpec("table"),
      "rover_can_driver_devices_status.data[].device_name",
      "y",
    );
    const { container } = show(spec);
    await waitFor(() => expect(bodyRows(container)).toHaveLength(3));
    const headers = screen.getAllByRole("columnheader").map((h) => h.dataset.column);
    expect(headers).toEqual(["t_ns", "idx", "device_name"]);
    const idx = bodyRows(container).map((r) => within(r).getAllByRole("gridcell")[1]?.textContent);
    expect(idx).toEqual(["0", "1", "0"]);
    fireEvent.click(bodyRow(container, 1));
    await screen.findByRole("dialog");
    const call = calls.find((c) => c.path.endsWith("/record"));
    expect(call?.query.get("entry")).toBe("rover_can_driver_devices_status");
    expect(call?.query.get("row")).toBe("7");
  });

  it("marks the playhead row when the rows are sorted by another column", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(poseResult(10)) });
    const spec = { ...poseSpec(), style: { sort: { column: "pose.position.y", desc: false } } };
    const { container } = show(spec);
    await waitFor(() => expect(bodyRows(container)).toHaveLength(10));
    act(() => useTimeStore.getState().setPlayhead(at(100.61)));
    const marked = bodyRows(container).filter((r) => r.dataset.playhead === "true");
    expect(marked.map((r) => within(r).getAllByRole("gridcell")[2]?.textContent)).toEqual([
      "6.000000",
    ]);
  });
});
