import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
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

function show(spec: ViewSpec, table: Table) {
  mockFetch({ [QUERY]: () => arrowResponse(table) });
  const onChange = vi.fn<(next: ViewSpec) => void>();
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<SummaryRenderer spec={spec} ctx={ctx} width={800} height={400} onChange={onChange} />, {
    wrapper,
  });
  return { onChange };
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
    const [all, one] = await screen.findAllByRole("group", { name: CURRENT });
    const rows = within(all as HTMLElement).getAllByRole("row");
    expect(rows.map((r) => r.textContent)).toEqual(["min10 A", "max20 A", "mean15 A", "count360"]);
    expect(within(one as HTMLElement).queryByRole("table")).toBeNull();
    expect((one as HTMLElement).querySelector(".rde-summary-big")).toHaveTextContent("20 A");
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
});
