import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { enc, openTestSession, specOf, testCtx } from "../test/viewTypes";
import { registerView } from "../views/registry";
import { timeSeriesType } from "../views/timeseries";
import { Shelf } from "./Shelf";

registerView(timeSeriesType);

function Harness(p: { initial: ViewSpec; spy(s: ViewSpec): void }) {
  const [spec, setSpec] = useState(p.initial);
  return (
    <Shelf
      id="x"
      spec={spec}
      ctx={testCtx}
      onChange={(next) => {
        p.spy(next);
        setSpec(next);
      }}
    />
  );
}

/** Shows the X shelf of a time series with Time on X and `y` on Y, and opens the Time chip menu. */
function openTimeMenu(y: string) {
  const spy = vi.fn<(s: ViewSpec) => void>();
  render(<Harness initial={specOf("timeseries", { x: enc("@time"), y: [enc(y)] })} spy={spy} />);
  const chip = screen.getByTestId("field-chip");
  fireEvent.click(within(chip).getByRole("button", { name: /^Time/ }));
  return { spy, chip, menu: screen.getByRole("dialog", { name: "Options of Time" }) };
}

beforeEach(() => {
  openTestSession();
});

describe("TimeChipMenu", () => {
  it("sets show as since start", () => {
    const { spy, menu } = openTimeMenu("vesc1_current.data");
    fireEvent.change(within(menu).getByRole("combobox", { name: "Show as" }), {
      target: { value: "since_start" },
    });
    expect(spy.mock.lastCall?.[0].encodings.x?.time_format).toBe("since_start");
  });

  it("offers Like the timeline, which sets time_format null", () => {
    const { spy, menu } = openTimeMenu("vesc1_current.data");
    const showAs = within(menu).getByRole("combobox", { name: "Show as" });
    expect([...showAs.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "like the timeline",
      "clock (13:21:42)",
      "since start (T+00:23:41)",
      "seconds since start",
    ]);
    // a new Time encoding has no format of its own
    expect(showAs).toHaveValue("timeline");
    fireEvent.change(showAs, { target: { value: "clock" } });
    expect(spy.mock.lastCall?.[0].encodings.x?.time_format).toBe("clock");
    fireEvent.change(showAs, { target: { value: "timeline" } });
    expect(spy.mock.lastCall?.[0].encodings.x?.time_format).toBeNull();
  });

  it("sets bin 1 min", () => {
    const { spy, menu } = openTimeMenu("vesc1_current.data");
    const bin = within(menu).getByRole("combobox", { name: "Bin" });
    expect([...bin.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "none",
      "10 s",
      "1 min",
      "5 min",
    ]);
    fireEvent.change(bin, { target: { value: "60" } });
    expect(spy.mock.lastCall?.[0].encodings.x?.bin).toEqual({ time_ns: 60_000_000_000 });
    fireEvent.change(bin, { target: { value: "none" } });
    expect(spy.mock.lastCall?.[0].encodings.x?.bin).toBeNull();
  });

  it("header stamp switch shows on the chip", () => {
    const { spy, chip, menu } = openTimeMenu("robot_pose.pose.position.x");
    expect(chip).not.toHaveTextContent("header stamp");
    fireEvent.click(within(menu).getByRole("switch", { name: "Use header stamp" }));
    expect(spy.mock.lastCall?.[0].encodings.x?.use_stamp).toBe(true);
    expect(screen.getByTestId("field-chip")).toHaveTextContent("header stamp");
    expect(screen.getByRole("button", { name: "Time header stamp" })).toBeInTheDocument();
  });

  it("hides the header stamp switch without stamps", () => {
    const { menu } = openTimeMenu("vesc1_current.data");
    expect(within(menu).queryByRole("switch", { name: "Use header stamp" })).toBeNull();
  });
});
