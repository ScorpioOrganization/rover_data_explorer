// Every gesture that adds a field keeps a whole list on the table's Y shelf (acceptsWholeList,
// ruling R-M2-33): a drop on the view, a drop on the shelf, the shelf's field picker and a double
// click in the data tree (addFieldToSelected). Other shelves still take element [0].
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { ViewFrame } from "../../app/workspace/ViewFrame";
import { Shelf } from "../../builder/Shelf";
import { addFieldChecked } from "../../builder/shelfLogic";
import { createQueryClient } from "../../data/queryClient";
import { FIELD_MIME } from "../../datatree/drag";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { emptyViewSpec } from "../../model/viewSpec";
import { mockFetch } from "../../test/fetchMock";
import { S0, at } from "../../test/fixtures/schema";
import { openTestSession, specOf, testCtx } from "../../test/viewTypes";
import { registerView } from "../registry";
import { timeSeriesType } from "../timeseries";
import { tableType } from "./index";

registerView(timeSeriesType);
registerView(tableType);

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  openTestSession();
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) }, { t0_ns: at(100), t1_ns: at(200) });
  mockFetch({});
});

const ws = () => useWorkspaceStore.getState();
const yOf = (spec: ViewSpec | undefined) => spec?.encodings.y.map((e) => e.field);

function drop(target: HTMLElement, field: string) {
  const payload = JSON.stringify({ field });
  const dataTransfer = {
    types: [FIELD_MIME],
    getData: (t: string) => (t === FIELD_MIME ? payload : ""),
    dropEffect: "none",
  };
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
}

function ShelfHarness(p: { initial: ViewSpec; spy(s: ViewSpec): void }) {
  const [spec, setSpec] = useState(p.initial);
  return (
    <Shelf
      id="y"
      spec={spec}
      ctx={testCtx}
      onChange={(next) => {
        p.spy(next);
        setSpec(next);
      }}
    />
  );
}

describe("whole lists on the table Y shelf", () => {
  it("only the table Y shelf opts in", () => {
    expect(tableType.shelves.find((s) => s.id === "y")?.acceptsWholeList).toBe(true);
    expect(tableType.shelves.find((s) => s.id === "filter")?.acceptsWholeList).toBeFalsy();
    expect(timeSeriesType.shelves.some((s) => s.acceptsWholeList)).toBe(false);
  });

  it("addFieldChecked keeps the list for a table and takes [0] for a time series", () => {
    const table = addFieldChecked(emptyViewSpec("table"), "joint_states.position", testCtx);
    expect("spec" in table && yOf(table.spec)).toEqual(["joint_states.position"]);
    const ts = addFieldChecked(emptyViewSpec("timeseries"), "joint_states.position", testCtx);
    expect("spec" in ts && yOf(ts.spec)).toEqual(["joint_states.position[0]"]);
  });

  it("a double click in the data tree adds the whole list to a selected table", () => {
    const id = ws().addView(emptyViewSpec("table"));
    ws().selectView(id);
    expect(ws().addFieldToSelected("joint_states.position")).toBe(true);
    expect(yOf(ws().views[id])).toEqual(["joint_states.position"]);
  });

  it("a drop on the table view adds the whole list", () => {
    const id = ws().addView(emptyViewSpec("table"));
    render(
      <QueryClientProvider client={createQueryClient()}>
        <ViewFrame viewId={id} />
      </QueryClientProvider>,
    );
    drop(screen.getByTestId(`view-${id}`), "joint_states.velocity");
    expect(yOf(ws().views[id])).toEqual(["joint_states.velocity"]);
  });

  it("a drop on the shelf and the shelf's picker add the whole list", () => {
    const spy = vi.fn<(s: ViewSpec) => void>();
    render(<ShelfHarness initial={specOf("table", {})} spy={spy} />);
    const shelf = document.querySelector<HTMLElement>('[data-shelf="y"]') as HTMLElement;
    drop(shelf, "joint_states.position");
    expect(yOf(spy.mock.lastCall?.[0])).toEqual(["joint_states.position"]);

    fireEvent.click(within(shelf).getByRole("button", { name: "Add a field to Y" }));
    const picker = screen.getByRole("dialog", { name: "Add a field to Y" });
    fireEvent.click(within(picker).getByText("joint_states.velocity"));
    expect(yOf(spy.mock.lastCall?.[0])).toEqual(["joint_states.position", "joint_states.velocity"]);
  });
});
