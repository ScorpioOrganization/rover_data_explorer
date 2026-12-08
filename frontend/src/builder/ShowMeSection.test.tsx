import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isTime } from "../model/fieldRef";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { enc, openTestSession, specOf, testCtx, testViewType, yEntries } from "../test/viewTypes";
import { registerView } from "../views/registry";
import { timeSeriesType } from "../views/timeseries";
import { ShowMeSection } from "./ShowMeSection";

registerView(timeSeriesType);
// table: fields of one topic; events: state fields only
registerView(testViewType("table", "table", (e) => e.y.length > 0 && yEntries(e).length === 1));
registerView(
  testViewType(
    "events",
    "events",
    (e, ctx) =>
      e.y.length > 0 && e.y.every((y) => !isTime(y.field) && ctx.field(y.field)?.role === "state"),
  ),
);

function show(spec: ViewSpec) {
  const onChange = vi.fn<(s: ViewSpec) => void>();
  render(<ShowMeSection spec={spec} ctx={testCtx} onChange={onChange} />);
  return onChange;
}

/** The mark buttons (the section header has its own buttons). */
function marks(): HTMLElement[] {
  return within(screen.getByRole("toolbar", { name: "Show me" })).getAllByRole("button");
}

beforeEach(() => {
  openTestSession();
});

describe("ShowMeSection", () => {
  it("enables only marks whose types accept the shelves", () => {
    const spec = specOf("timeseries", {
      y: [enc("vesc1_current.data"), enc("vesc1_temperature.data")],
    });
    const onChange = show(spec);
    expect(screen.getByRole("button", { name: "Line" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "test.mark.table" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "test.mark.events" })).toBeDisabled();
    // the current mark is shown as pressed
    expect(screen.getByRole("button", { name: "Line" })).toHaveAttribute("aria-pressed", "true");
    // order of MARK_ORDER: line before table before events
    const names = marks().map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["Line", "test.mark.table", "test.mark.events"]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("click applies the mark", () => {
    const spec = specOf("timeseries", { y: [enc("autonomy_manager_state.state")] });
    const onChange = show(spec);
    fireEvent.click(screen.getByRole("button", { name: "test.mark.events" }));
    expect(onChange.mock.lastCall?.[0]).toMatchObject({ id: spec.id, kind: "events" });
  });

  it("shows no button for unregistered marks", () => {
    show(specOf("timeseries", { y: [enc("vesc1_current.data")] }));
    expect(screen.queryByRole("button", { name: "Heatmap" })).toBeNull();
    expect(screen.queryByRole("button", { name: /heatmap/i })).toBeNull();
    expect(marks()).toHaveLength(3);
  });
});
