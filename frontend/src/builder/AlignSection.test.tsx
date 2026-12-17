import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { enc, openTestSession, specOf, testCtx, testViewType } from "../test/viewTypes";
import { registerView } from "../views/registry";
import { timeSeriesType } from "../views/timeseries";
import { AlignSection, defaultToleranceText, showsAlign } from "./AlignSection";

registerView(timeSeriesType);
registerView(testViewType("scatter", "scatter", (e) => e.x !== null && e.y.length > 0));

function Harness(p: { initial: ViewSpec; spy(s: ViewSpec): void }) {
  const [spec, setSpec] = useState(p.initial);
  return (
    <AlignSection
      spec={spec}
      ctx={testCtx}
      onChange={(next) => {
        p.spy(next);
        setSpec(next);
      }}
    />
  );
}

function show(spec: ViewSpec) {
  const spy = vi.fn<(s: ViewSpec) => void>();
  render(<Harness initial={spec} spy={spy} />);
  return spy;
}

// base vesc1_current (the Y topic), matched vesc1_temperature (hold 25 s)
const pairing = specOf("scatter", {
  x: enc("vesc1_temperature.data"),
  y: [enc("vesc1_current.data")],
});

const split = specOf("timeseries", {
  y: [enc("vesc1_current.data")],
  split: enc("autonomy_manager_state.state"),
});

beforeEach(() => {
  openTestSession();
});

describe("AlignSection", () => {
  it("shows the default tolerance per matched topic", () => {
    expect(defaultToleranceText(split, testCtx)).toBe(
      "default: autonomy_manager_state until it changes",
    );
    expect(defaultToleranceText(pairing, testCtx)).toBe("default: vesc1_temperature 25 s");
    const three = {
      ...pairing,
      encodings: { ...pairing.encodings, color: enc("vesc1_current.data") },
      align: { base: "vesc1_current", method: "previous" as const, tolerance_s: null },
    };
    three.encodings.y = [enc("vesc1_current.data"), enc("autonomy_manager_state.state")];
    expect(defaultToleranceText(three, testCtx)).toBe(
      "default: vesc1_temperature 25 s, autonomy_manager_state until it changes",
    );
    show(pairing);
    expect(screen.getByLabelText("Tolerance in seconds")).toHaveAttribute(
      "placeholder",
      "default: vesc1_temperature 25 s",
    );
  });

  it("clearing the tolerance sets it back to null", () => {
    const spy = show(pairing);
    const input = screen.getByLabelText("Tolerance in seconds");
    fireEvent.change(input, { target: { value: "3" } });
    expect(spy.mock.lastCall?.[0].align).toEqual({
      base: "vesc1_current",
      method: "previous",
      tolerance_s: 3,
    });
    fireEvent.change(input, { target: { value: "" } });
    expect(spy.mock.lastCall?.[0].align?.tolerance_s).toBeNull();
    expect(input).toHaveValue(null);
  });

  it("refuses a negative tolerance", () => {
    const spy = show(pairing);
    fireEvent.change(screen.getByLabelText("Tolerance in seconds"), { target: { value: "-1" } });
    expect(spy).not.toHaveBeenCalled();
  });

  it("changing the method updates the explanation", () => {
    const spy = show(pairing);
    expect(screen.getByText(/the last sample at or before each base time/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Method" }), {
      target: { value: "nearest" },
    });
    expect(spy.mock.lastCall?.[0].align?.method).toBe("nearest");
    expect(screen.queryByText(/the last sample at or before each base time/)).toBeNull();
    expect(screen.getByText(/the sample closest to each base time/)).toBeInTheDocument();
  });

  it("choosing a base topic writes it", () => {
    const spy = show(pairing);
    fireEvent.change(screen.getByRole("combobox", { name: "Base topic" }), {
      target: { value: "vesc1_temperature" },
    });
    expect(spy.mock.lastCall?.[0].align?.base).toBe("vesc1_temperature");
    expect(screen.getByLabelText("Tolerance in seconds")).toHaveAttribute(
      "placeholder",
      "default: vesc1_current 1.25 s",
    );
  });

  it("is not shown for views that read every field on its own times", () => {
    const y = [enc("vesc1_current.data"), enc("autonomy_manager_state.state")];
    expect(showsAlign(specOf("summary", { y }))).toBe(false);
    expect(showsAlign(specOf("events", { y }))).toBe(false);
    expect(showsAlign(specOf("bar", { y }))).toBe(true);
  });
});
