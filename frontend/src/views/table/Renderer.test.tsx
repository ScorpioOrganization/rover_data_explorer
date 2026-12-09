import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Int32, vectorFromArray } from "apache-arrow";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { createQueryClient } from "../../data/queryClient";
import type { RecordTree } from "../../model/generated/RecordTree";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { formatClock } from "../../model/time";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { arrowResponse, arrowTable, f64, i64, u64 } from "../../test/arrow";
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
  bodyRows(c).map((r) => within(r).getAllByRole("cell")[2]?.textContent);

describe("Renderer", () => {
  it("shows the empty state when no fields are on the shelves", () => {
    const { calls } = mockFetch({});
    show(emptyViewSpec("table"));
    expect(screen.getByText("Drag fields from the data tree onto X, Y, Color")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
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
    const first = within(bodyRow(container, 0)).getAllByRole("cell");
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

  it("writes enum cells with label and number", async () => {
    mockFetch({
      [QUERY]: () =>
        arrowResponse(
          arrowTable(
            {
              t_ns: i64([at(110), at(120)]),
              stamp_ns: i64([null, null]),
              row: u64([0, 1]),
              state: vectorFromArray([2, 9], new Int32()),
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
    const cells = bodyRows(container).map((r) => within(r).getAllByRole("cell")[1]?.textContent);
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
    expect(within(marked[0] as HTMLElement).getAllByRole("cell")[2]?.textContent).toBe("4.000000");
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
    await waitFor(() => expect(within(drawer).getByRole("alert")).toBeInTheDocument());
  });
});
