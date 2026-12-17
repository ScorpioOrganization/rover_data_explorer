import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Table } from "apache-arrow";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { createQueryClient } from "../../data/queryClient";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { sessionWindow } from "../../model/time";
import { arrowResponse } from "../../test/arrow";
import { mockFetch } from "../../test/fetchMock";
import { TEST_SCHEMA } from "../common2d";
import { getViewHandle } from "../viewHandles";
import {
  CURRENT,
  CURRENT_ROWS,
  STATE,
  STATE_ROWS,
  ctx,
  summarySpec,
  summaryTable,
} from "./fixtures";
import { SummaryRenderer } from "./SummaryRenderer";

const KEY = TEST_SCHEMA.session_key;
const QUERY = `POST /api/v1/sessions/${KEY}/query`;
const GONE = "vesc9_current.data";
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
});

function show(spec: ViewSpec, table: Table, width = 800) {
  mockFetch({ [QUERY]: () => arrowResponse(table) });
  const onChange = vi.fn<(next: ViewSpec) => void>();
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<SummaryRenderer spec={spec} ctx={ctx} width={width} height={400} onChange={onChange} />, {
    wrapper,
  });
  return { onChange };
}

/** Like show, with a second answer that comes when it is released, and a way to change the spec. */
function showThenWait(spec: ViewSpec, first: Table, second: Table) {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  let n = 0;
  mockFetch({
    [QUERY]: async () => {
      if (n++ === 0) return arrowResponse(first);
      await held;
      return arrowResponse(second);
    },
  });
  const client = createQueryClient();
  const ui = (s: ViewSpec) => (
    <QueryClientProvider client={client}>
      <SummaryRenderer spec={s} ctx={ctx} width={800} height={400} onChange={vi.fn()} />
    </QueryClientProvider>
  );
  const { rerender } = render(ui(spec));
  return { release, change: (s: ViewSpec) => rerender(ui(s)), queries: () => n };
}

const tile = (name: string) => screen.findByRole("group", { name });

describe("SummaryRenderer", () => {
  it("formats durations", async () => {
    show(summarySpec([STATE]), summaryTable(STATE_ROWS));
    const state = await tile(STATE);
    const item = within(state).getByText("EXECUTE").closest("li");
    expect(item).toHaveTextContent("1 min 20 s");
    expect(item).toHaveTextContent("44.4 %");
    expect(screen.getByText(/time window: 3 min/i)).toBeInTheDocument();
  });

  it("shows several statistics as a table and one as a big value", async () => {
    show(
      summarySpec([CURRENT], [CURRENT, "max"]),
      summaryTable([...CURRENT_ROWS, [CURRENT, "max", 20]]),
    );
    const all = await tile(CURRENT);
    const one = await tile(`${CURRENT}, max`);
    const rows = within(all).getAllByRole("row");
    expect(rows.map((r) => r.textContent)).toEqual(["min10 A", "max20 A", "mean15 A", "count360"]);
    expect(within(one).queryByRole("table")).toBeNull();
    expect(one.querySelector(".rde-summary-big")).toHaveTextContent("20 A");
  });

  it("marks the fields the session lacks and still shows the others", async () => {
    show(summarySpec([GONE], [CURRENT]), summaryTable(CURRENT_ROWS, [GONE]));
    expect(await tile(GONE)).toHaveTextContent(/not in this session/i);
    expect(await tile(CURRENT)).toHaveTextContent("15 A");
  });

  it("is empty when every field is missing", async () => {
    const { onChange } = show(summarySpec([GONE]), summaryTable([], [GONE], 0));
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("data-reason", "topic_missing");
    fireEvent.click(within(status).getByRole("button"));
    expect(onChange.mock.calls[0]?.[0].encodings.y).toEqual([]);
  });

  it("shows the time in a state that began before the window", async () => {
    const rows = [[STATE, "time_in_state", 180, "EXECUTE"]] as [string, string, number, string][];
    show(summarySpec([STATE]), summaryTable(rows, [], 0));
    expect(await tile(STATE)).toHaveTextContent("3 min");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the time in a state also when the conditions leave no record", async () => {
    const rows = [[STATE, "time_in_state", 50, "EXECUTE"]] as [string, string, number, string][];
    show(summarySpec([STATE]), summaryTable(rows, [], 5, 0));
    expect(await tile(STATE)).toHaveTextContent("50 s");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says when the conditions exclude everything", async () => {
    show(summarySpec([STATE]), summaryTable([[STATE, "count", 0]], [], 5, 0));
    expect(await screen.findByRole("status")).toHaveAttribute("data-reason", "all_excluded");
  });

  it("marks the tiles when a topic of the session lacks every field", async () => {
    const gone = "vesc1_current.nothere";
    show(summarySpec([gone]), summaryTable([], [gone], 0));
    expect(await tile(gone)).toHaveTextContent(/not in this session/i);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps the tiles of the last result until the next statistics arrive", async () => {
    const view = showThenWait(
      summarySpec([CURRENT]),
      summaryTable(CURRENT_ROWS),
      summaryTable([[CURRENT, "median", 14]]),
    );
    await tile(CURRENT);
    view.change(summarySpec([CURRENT, "median"]));
    await waitFor(() => expect(view.queries()).toBe(2));
    expect(within(screen.getByRole("group", { name: CURRENT })).getAllByRole("row")).toHaveLength(
      4,
    );
    view.release();
    expect(await tile(`${CURRENT}, median`)).toHaveTextContent("14 A");
  });

  it("keeps percentages and footer of the last window until the next result arrives", async () => {
    const view = showThenWait(
      summarySpec([STATE]),
      summaryTable(STATE_ROWS),
      summaryTable([[STATE, "time_in_state", 45, "EXECUTE"]]),
    );
    await tile(STATE);
    const t0_ns = TEST_SCHEMA.start_ns;
    act(() => useTimeStore.getState().setWindow({ t0_ns, t1_ns: t0_ns + 90e9 }));
    await waitFor(() => expect(view.queries()).toBe(2));
    expect(screen.getByText("EXECUTE").closest("li")).toHaveTextContent("44.4 %");
    expect(screen.getByText(/time window: 3 min/i)).toBeInTheDocument();
    view.release();
    await waitFor(() =>
      expect(screen.getByText("EXECUTE").closest("li")).toHaveTextContent("50 %"),
    );
    expect(screen.getByText(/time window: 1 min 30 s/i)).toBeInTheDocument();
  });

  it("says when there is no data in the window", async () => {
    show(summarySpec([CURRENT]), summaryTable([[CURRENT, "count", 0]], [], 0));
    expect(await screen.findByRole("status")).toHaveAttribute("data-reason", "no_data");
  });

  it("uses the columns of the style", async () => {
    show({ ...summarySpec([CURRENT]), style: { columns: 3 } }, summaryTable(CURRENT_ROWS));
    const grid = (await tile(CURRENT)).parentElement;
    expect(grid?.style.gridTemplateColumns).toContain("repeat(3");
  });

  it("exports the tiles as svg", async () => {
    const spec = summarySpec([STATE]);
    show(spec, summaryTable(STATE_ROWS));
    await tile(STATE);
    const blob = await getViewHandle(spec.id)?.toSvg();
    expect(blob?.type).toBe("image/svg+xml");
    expect(await blob?.text()).toContain("EXECUTE");
  });

  it("exports no image of an empty view", async () => {
    const spec = summarySpec([CURRENT]);
    show(spec, summaryTable([[CURRENT, "count", 0]], [], 0));
    await screen.findByRole("status");
    await expect(getViewHandle(spec.id)?.toSvg()).rejects.toThrow(/no tiles/);
    await expect(getViewHandle(spec.id)?.toPng()).rejects.toThrow(/no tiles/);
  });

  it("exports as many columns as the screen shows", async () => {
    const spec = summarySpec([CURRENT], [CURRENT, "max"], [CURRENT, "min"]);
    const rows = [
      ...CURRENT_ROWS,
      [CURRENT, "max", 20],
      [CURRENT, "min", 10],
    ] as typeof CURRENT_ROWS;
    // three tiles of 230 px fit in 700 px, but not with their gaps and the padding
    show(spec, summaryTable(rows), 700);
    await tile(CURRENT);
    const svg = await (await getViewHandle(spec.id)?.toSvg())?.text();
    const lefts = [...(svg ?? "").matchAll(/translate\((\S+) /g)].map((m) => m[1]);
    expect(new Set(lefts).size).toBe(2);
  });
});
