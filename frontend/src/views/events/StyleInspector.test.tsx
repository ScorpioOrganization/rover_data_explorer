import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { eventsCtx as ctx } from "./fixtures";
import { readStyle } from "./style";
import { EventsStyleInspector } from "./StyleInspector";

function specOf(style: Record<string, unknown> = {}): ViewSpec {
  let s = emptyViewSpec("events");
  s = addFieldToSpec(s, "autonomy_manager_state.state", "y");
  s = addFieldToSpec(s, "errors_counter.data", "y");
  s = addFieldToSpec(s, "estop.data", "y");
  return { ...s, style };
}

describe("StyleInspector", () => {
  it("hides, shows and reorders lanes through the style", () => {
    const onChange = vi.fn<(next: ViewSpec) => void>();
    const { rerender } = render(
      <EventsStyleInspector spec={specOf()} ctx={ctx} onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole("switch", { name: "errors_counter.data" }));
    expect(onChange.mock.calls[0]?.[0].style.hidden).toEqual(["errors_counter.data"]);

    rerender(
      <EventsStyleInspector
        spec={specOf({ hidden: ["errors_counter.data"] })}
        ctx={ctx}
        onChange={onChange}
      />,
    );
    const shown = screen.getByRole("switch", { name: "errors_counter.data" });
    expect(shown).toHaveAttribute("aria-checked", "false");
    fireEvent.click(shown);
    expect(onChange.mock.calls[1]?.[0].style.hidden).toEqual([]);

    expect(
      screen.getByRole("button", { name: "Move autonomy_manager_state.state up" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Move estop.data up" }));
    expect(onChange.mock.calls[2]?.[0].style.laneOrder).toEqual([
      "autonomy_manager_state.state",
      "estop.data",
      "errors_counter.data",
    ]);
  });

  it("reads only well typed style keys", () => {
    expect(readStyle({ laneOrder: ["a", 1], hidden: "b", other: 2 })).toEqual({ laneOrder: ["a"] });
    expect(readStyle(null)).toEqual({});
  });
});
