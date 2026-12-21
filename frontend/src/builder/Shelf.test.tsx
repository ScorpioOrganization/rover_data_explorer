import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTimeStore } from "../app/stores/timeStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { FIELD_MIME } from "../datatree/drag";
import type { Condition } from "../model/generated/Condition";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { mockFetch } from "../test/fetchMock";
import { S0, at, testSchema } from "../test/fixtures/schema";
import { enc, openTestSession, specOf, testCtx } from "../test/viewTypes";
import { withQueryClient } from "../test/withQueryClient";
import { registerView } from "../views/registry";
import { timeSeriesType } from "../views/timeseries";
import type { ShelfId } from "../views/types";
import { CHIP_MIME } from "./FieldChip";
import { Shelf } from "./Shelf";

registerView(timeSeriesType);

/** Renders a shelf over a spec kept in state; `spy` sees every change. */
function Harness(p: { id: ShelfId; initial: ViewSpec; spy(s: ViewSpec): void }) {
  const [spec, setSpec] = useState(p.initial);
  return (
    <Shelf
      id={p.id}
      spec={spec}
      ctx={testCtx}
      onChange={(next) => {
        p.spy(next);
        setSpec(next);
      }}
    />
  );
}

function show(id: ShelfId, spec: ViewSpec) {
  const spy = vi.fn<(s: ViewSpec) => void>();
  const { unmount } = render(withQueryClient(<Harness id={id} initial={spec} spy={spy} />));
  const shelf = document.querySelector<HTMLElement>(`[data-shelf="${id}"]`);
  if (!shelf) throw new Error(`no shelf ${id}`);
  return { spy, shelf, unmount };
}

function drop(target: HTMLElement, field: string) {
  const data: Record<string, string> = { [FIELD_MIME]: JSON.stringify({ field }) };
  const dataTransfer = {
    types: [FIELD_MIME],
    getData: (type: string) => data[type] ?? "",
    dropEffect: "none",
  };
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
}

beforeEach(() => {
  openTestSession();
  document.querySelector(".rde-toasts")?.remove();
});

describe("Shelf", () => {
  it("accepts a dropped field and adds a chip", () => {
    const { spy, shelf } = show("y", specOf("timeseries", {}));
    drop(shelf, "vesc1_current.data");
    expect(spy.mock.lastCall?.[0].encodings.y.map((e) => e.field)).toEqual(["vesc1_current.data"]);
    expect(within(shelf).getByText("vesc1_current.data")).toBeInTheDocument();
    expect(within(shelf).getByText("A")).toBeInTheDocument();
  });

  it("a dropped list of numbers adds element [0]; a list of texts is refused", () => {
    const { spy, shelf } = show("y", specOf("timeseries", {}));
    drop(shelf, "joint_states.position");
    expect(spy.mock.lastCall?.[0].encodings.y.map((e) => e.field)).toEqual([
      "joint_states.position[0]",
    ]);
    spy.mockClear();
    drop(shelf, "joint_states.name");
    expect(spy).not.toHaveBeenCalled();
    expect(
      screen.getByText("A time series draws numbers, enums and true or false fields."),
    ).toBeInTheDocument();
  });

  it("refuses a field the shelf does not accept and says why", () => {
    const { spy, shelf } = show("y", specOf("timeseries", {}));
    drop(shelf, "@time");
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByText("Time is the X of a time series.")).toBeInTheDocument();
  });

  it("says a shelf the mark does not use is unused and refuses drops on it", () => {
    const { spy, shelf } = show("color", specOf("timeseries", {}));
    expect(shelf).toHaveAttribute("data-unused", "true");
    expect(
      within(shelf).getByText("Line does not use Color; choose a mark that does."),
    ).toBeVisible();
    drop(shelf, "vesc1_current.data");
    expect(spy).not.toHaveBeenCalled();
  });

  it("x removes the chip", () => {
    const { spy, shelf } = show(
      "y",
      specOf("timeseries", { y: [enc("vesc1_current.data"), enc("vesc1_temperature.data")] }),
    );
    const chips = within(shelf).getAllByTestId("field-chip");
    fireEvent.click(
      within(chips[0] as HTMLElement).getByRole("button", { name: "Remove vesc1_current.data" }),
    );
    expect(spy.mock.lastCall?.[0].encodings.y.map((e) => e.field)).toEqual([
      "vesc1_temperature.data",
    ]);
    expect(within(shelf).queryByText("vesc1_current.data")).toBeNull();
  });

  it("adds a field from the field picker, offering only fields the shelf takes", () => {
    const { spy, shelf } = show("split", specOf("timeseries", { y: [enc("vesc1_current.data")] }));
    fireEvent.click(within(shelf).getByRole("button", { name: "Add a field to Split by" }));
    const picker = screen.getByRole("dialog", { name: "Add a field to Split by" });
    expect(within(picker).queryByText("vesc1_current.data")).toBeNull();
    fireEvent.click(within(picker).getByText("autonomy_manager_state.state"));
    expect(spy.mock.lastCall?.[0].encodings.split?.field).toBe("autonomy_manager_state.state");
    expect(screen.queryByRole("dialog", { name: "Add a field to Split by" })).toBeNull();
  });

  it("a chip has its full name as title and accessible name", () => {
    const { shelf } = show("y", specOf("timeseries", { y: [enc("vesc1_current.data")] }));
    const body = within(shelf).getByRole("button", { name: "vesc1_current.data A" });
    expect(body.closest("[title]")).toHaveAttribute("title", "vesc1_current.data");
    // the name alone is shortened, at its start; the unit is not part of it
    const name = within(shelf).getByText("vesc1_current.data").closest(".rde-cut-start");
    expect(name).toHaveTextContent(/^vesc1_current\.data$/);
  });

  it("the chip menu moves a field to another axis", () => {
    const y = [enc("vesc1_current.data"), enc("vesc1_temperature.data")];
    const { shelf, spy } = show("y", specOf("timeseries", { y }));
    // one axis: the chips say nothing about it
    expect(within(shelf).queryByTestId("chip-axis")).toBeNull();
    fireEvent.click(within(shelf).getByRole("button", { name: "vesc1_temperature.data °C" }));
    const select = screen.getByRole("combobox", { name: "Axis" });
    expect(select).toHaveValue("0");
    expect([...select.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "Left",
      "Right",
      "Left 2",
    ]);
    fireEvent.change(select, { target: { value: "1" } });
    expect(spy.mock.lastCall?.[0].style).toEqual({ axes: { "vesc1_temperature.data": 1 } });
    expect(
      within(shelf)
        .getAllByTestId("chip-axis")
        .map((e) => e.textContent),
    ).toEqual(["Left", "Right"]);
    expect(
      within(shelf).getByRole("button", { name: "vesc1_temperature.data °C Right" }),
    ).toBeInTheDocument();
  });

  it("chips of several axes have a dot in the colour of their line", () => {
    const root = document.documentElement.style;
    for (let i = 1; i <= 8; i++) root.setProperty(`--rde-c${i}`, `rgb(${i}, 0, 0)`);
    const y = [enc("vesc1_current.data"), enc("vesc1_temperature.data")];
    const style = { axes: { "vesc1_temperature.data": 1 } };
    const dots = () =>
      [...document.querySelectorAll<HTMLElement>(".rde-shelf-dot")].map((e) => e.style.background);
    const first = show("y", { ...specOf("timeseries", { y }), style });
    expect(dots()).toEqual(["rgb(1, 0, 0)", "rgb(2, 0, 0)"]);
    first.unmount();
    // a split field has several lines
    const split = enc("autonomy_manager_state.state");
    show("y", { ...specOf("timeseries", { y, split }), style });
    expect(dots()).toEqual([]);
    root.cssText = "";
  });

  it("a dropped field of another unit gets the next axis", () => {
    const { shelf, spy } = show("y", specOf("timeseries", { y: [enc("vesc1_current.data")] }));
    drop(shelf, "vesc1_temperature.data");
    expect(spy.mock.lastCall?.[0].style).toEqual({ axes: { "vesc1_temperature.data": 1 } });
  });

  it("names a chip with its unit and its remove button with the field", () => {
    const { shelf } = show("y", specOf("timeseries", { y: [enc("vesc1_current.data")] }));
    expect(within(shelf).getByRole("button", { name: "vesc1_current.data A" })).toHaveAttribute(
      "aria-haspopup",
      "dialog",
    );
    expect(
      within(shelf).getByRole("button", { name: "Remove vesc1_current.data" }),
    ).toBeInTheDocument();
  });

  it("a dropped field on Filter opens the condition form with it", () => {
    const { spy, shelf } = show("filter", specOf("timeseries", {}));
    drop(shelf, "vesc1_current.data");
    expect(spy).not.toHaveBeenCalled();
    const form = screen.getByRole("dialog", { name: "New view filter" });
    expect(within(form).getAllByText("vesc1_current.data").length).toBeGreaterThan(0);
  });

  it("a filter the server could not evaluate is red and names the reason", async () => {
    const filter: Condition = {
      id: "f1",
      expr: { type: "compare", field: "vesc1_current.data", op: ">", value: 1 },
      min_duration_s: null,
      mode: "only",
      enabled: true,
    };
    mockFetch({
      [`POST /api/v1/sessions/${testSchema.session_key}/conditions`]: () =>
        Response.json([{ id: "f1", intervals: [], error: { code: "bad_value", message: "x" } }]),
    });
    const all = { t0_ns: S0, t1_ns: at(600) };
    useTimeStore.getState().init(all, all);
    show("filter", { ...specOf("timeseries", {}), filters: [filter] });
    const chip = screen.getByTestId("condition-f1");
    await waitFor(() => expect(chip).toHaveAttribute("data-error", "bad_value"));
    expect(within(chip).getByRole("status")).toHaveTextContent("A value in this setting");
  });

  it("asks the server for nothing as long as the view has no enabled filter", async () => {
    const { calls } = mockFetch({});
    const all = { t0_ns: S0, t1_ns: at(600) };
    useTimeStore.getState().init(all, all);
    const { addCondition } = useWorkspaceStore.getState();
    addCondition({
      id: "c1",
      expr: { type: "compare", field: "vesc1_current.data", op: ">", value: 1 },
      min_duration_s: null,
      mode: "only",
      enabled: true,
    });
    show("filter", specOf("timeseries", {}));
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(calls).toEqual([]);
  });

  describe("order of the chips", () => {
    const three = () =>
      specOf("timeseries", {
        y: [enc("vesc1_current.data"), enc("vesc1_temperature.data"), enc("errors_counter.data")],
      });
    const order = (s: ViewSpec | undefined) => s?.encodings.y.map((e) => e.field);

    it("chips reorder with Alt+ArrowDown", () => {
      const { spy, shelf } = show("y", three());
      const button = within(shelf).getByRole("button", { name: "Remove vesc1_current.data" });
      button.focus();
      fireEvent.keyDown(button, { key: "ArrowDown", altKey: true });
      expect(order(spy.mock.lastCall?.[0])).toEqual([
        "vesc1_temperature.data",
        "vesc1_current.data",
        "errors_counter.data",
      ]);
      // the focus stays on the moved chip, so the key can be pressed again
      const moved = within(shelf).getByRole("button", { name: "Remove vesc1_current.data" });
      expect(moved).toHaveFocus();
      expect(within(shelf).getByTestId("shelf-moved")).toHaveTextContent(
        "vesc1_current.data is now 2 of 3",
      );
      fireEvent.keyDown(moved, { key: "ArrowUp", altKey: true });
      expect(order(spy.mock.lastCall?.[0])?.[0]).toBe("vesc1_current.data");
      // the first chip cannot go further up; without Alt nothing moves
      spy.mockClear();
      const first = within(shelf).getByRole("button", { name: "Remove vesc1_current.data" });
      fireEvent.keyDown(first, { key: "ArrowUp", altKey: true });
      fireEvent.keyDown(first, { key: "ArrowDown" });
      expect(spy).not.toHaveBeenCalled();
    });

    it("chips reorder by dragging one onto another", () => {
      const { spy, shelf } = show("y", three());
      const chips = within(shelf).getAllByTestId("field-chip");
      const dataTransfer = { types: [CHIP_MIME], setData: vi.fn(), getData: () => "" };
      fireEvent.dragStart(chips[0] as HTMLElement, { dataTransfer });
      expect(fireEvent.dragOver(chips[2] as HTMLElement, { dataTransfer })).toBe(false);
      fireEvent.drop(chips[2] as HTMLElement, { dataTransfer });
      expect(order(spy.mock.lastCall?.[0])).toEqual([
        "vesc1_temperature.data",
        "errors_counter.data",
        "vesc1_current.data",
      ]);
    });

    it("a drag inside the open menu of a chip does not move the chip", () => {
      const { shelf } = show("y", three());
      const chip = within(shelf).getAllByTestId("field-chip")[0] as HTMLElement;
      fireEvent.click(within(chip).getByRole("button", { name: /^vesc1_current/ }));
      const menu = screen.getByRole("dialog", { name: /vesc1_current/ });
      const dataTransfer = { types: [], setData: vi.fn(), getData: () => "" };
      fireEvent.dragStart(menu, { dataTransfer });
      expect(dataTransfer.setData).not.toHaveBeenCalled();
    });

    it("a chip dragged from another shelf is not taken", () => {
      const { spy, shelf } = show("y", three());
      const chips = within(shelf).getAllByTestId("field-chip");
      const dataTransfer = { types: [CHIP_MIME], setData: vi.fn(), getData: () => "" };
      expect(fireEvent.dragOver(chips[2] as HTMLElement, { dataTransfer })).toBe(true);
      fireEvent.drop(chips[2] as HTMLElement, { dataTransfer });
      expect(spy).not.toHaveBeenCalled();
    });
  });

  it("switches Ignore workspace conditions", () => {
    const { spy } = show("filter", specOf("timeseries", {}));
    fireEvent.click(screen.getByRole("switch", { name: "Ignore workspace conditions" }));
    expect(spy.mock.lastCall?.[0].ignore_workspace_conditions).toBe(true);
  });
});
