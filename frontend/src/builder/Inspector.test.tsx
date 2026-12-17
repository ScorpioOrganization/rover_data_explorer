import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { enc, openTestSession, specOf, testViewType, yEntries } from "../test/viewTypes";
import { withQueryClient } from "../test/withQueryClient";
import { registerView } from "../views/registry";
import { timeSeriesType } from "../views/timeseries";
import { Inspector } from "./Inspector";

registerView(timeSeriesType);
registerView(testViewType("events", "events", (e) => e.y.length > 0));
// A kind whose values pair across topics (as the M3 scatter): it uses the align settings.
registerView(testViewType("scatter", "scatter", (e) => e.x !== null && e.y.length > 0));
// A kind whose style names fields: its keepStyleValid forgets the fields no longer on Y.
registerView({
  ...testViewType("bar", "bar", (e) => e.y.length > 0),
  keepStyleValid: (s) => {
    const y = new Set(s.encodings.y.map((e) => e.field));
    const fields = (s.style as { fields?: string[] }).fields ?? [];
    return { ...s, style: { fields: fields.filter((f) => y.has(f)) } };
  },
});

function select(spec: ViewSpec) {
  const store = useWorkspaceStore.getState();
  store.addView(spec);
  store.selectView(spec.id);
  render(withQueryClient(<Inspector />));
}

function sectionTitles(): string[] {
  return [...document.querySelectorAll(".rde-inspector-section-toggle")].map(
    (b) => b.textContent ?? "",
  );
}

const twoTopics = specOf("timeseries", {
  y: [enc("vesc1_current.data"), enc("vesc1_temperature.data")],
});

beforeEach(() => {
  openTestSession();
});

describe("Inspector", () => {
  it("shows the sections in order for a time series", () => {
    select(twoTopics);
    expect(sectionTitles()).toEqual(["Mark", "Shelves", "Show me", "Align on", "Style", "Export"]);
    expect(screen.getByRole("region", { name: "Inspector" })).toBeInTheDocument();
  });

  it("hides Align on for fields of one topic and for events", () => {
    select(specOf("timeseries", { y: [enc("vesc1_current.data")] }));
    expect(sectionTitles()).not.toContain("Align on");
    act(() => useWorkspaceStore.getState().selectView(null));

    const events = specOf("events", {
      y: [enc("autonomy_manager_state.state"), enc("vesc1_current.data")],
    });
    expect(yEntries(events.encodings)).toHaveLength(2);
    act(() => {
      useWorkspaceStore.getState().addView(events);
      useWorkspaceStore.getState().selectView(events.id);
    });
    expect(sectionTitles()).toContain("Mark");
    expect(sectionTitles()).not.toContain("Align on");
  });

  it("shows base, method and tolerance for a pairing kind of two topics", () => {
    select(specOf("scatter", { x: enc("vesc1_temperature.data"), y: [enc("vesc1_current.data")] }));
    const base = screen.getByRole("combobox", { name: "Base topic" });
    expect([...base.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "vesc1_temperature",
      "vesc1_current (default)",
    ]);
    expect(base).toHaveValue("vesc1_current");
    expect(screen.getByRole("combobox", { name: "Method" })).toBeEnabled();
    expect(screen.getByLabelText("Tolerance in seconds")).toHaveAttribute(
      "placeholder",
      "default: vesc1_temperature 25 s",
    );
    expect(screen.queryByText("Each series on its own times.")).toBeNull();
  });

  it("time series of two topics says each series on its own times", () => {
    select(twoTopics);
    expect(screen.getByText("Each series on its own times.")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Base topic" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Method" })).toBeNull();
    expect(screen.queryByLabelText("Tolerance in seconds")).toBeNull();
  });

  it("time series split by another topic offers method and tolerance", () => {
    select(
      specOf("timeseries", {
        y: [enc("vesc1_current.data")],
        split: enc("autonomy_manager_state.state"),
      }),
    );
    expect(screen.getByText("Each series on its own times.")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Base topic" })).toBeNull();
    // a split always takes the previous sample (R-M2-14): shown, not offered as a choice
    const method = screen.getByRole("combobox", { name: "Method" });
    expect(method).toHaveValue("previous");
    expect(method).toBeDisabled();
    expect(screen.getByText(/Split by always takes the previous sample/)).toBeInTheDocument();
    expect(screen.getByLabelText("Tolerance in seconds")).toHaveAttribute(
      "placeholder",
      "default: autonomy_manager_state until it changes",
    );
  });

  it("shows the hint when nothing is selected", () => {
    render(withQueryClient(<Inspector />));
    expect(screen.getByText(/Select a view/)).toBeInTheDocument();
    expect(sectionTitles()).toEqual([]);
  });
});

describe("Inspector keeps align valid", () => {
  const stored = (id: string) => useWorkspaceStore.getState().views[id];

  it("lets the view type keep its style valid after an edit", () => {
    const spec: ViewSpec = {
      ...specOf("bar", { y: [enc("vesc1_current.data"), enc("vesc1_temperature.data")] }),
      style: { fields: ["vesc1_current.data", "vesc1_temperature.data"] },
    };
    select(spec);
    fireEvent.click(screen.getByRole("button", { name: "Remove vesc1_temperature.data" }));
    expect(stored(spec.id)?.style).toEqual({ fields: ["vesc1_current.data"] });
  });

  it("drops align when removing the base topic leaves one topic", () => {
    const spec: ViewSpec = {
      ...specOf("scatter", { x: enc("vesc1_temperature.data"), y: [enc("vesc1_current.data")] }),
      align: { base: "vesc1_temperature", method: "nearest", tolerance_s: 3 },
    };
    select(spec);
    fireEvent.click(screen.getByRole("button", { name: "Remove vesc1_temperature.data" }));
    expect(stored(spec.id)?.encodings.x).toBeNull();
    expect(stored(spec.id)?.align).toBeNull();
  });

  it("resets a base whose topic is gone to the default base", () => {
    const spec: ViewSpec = {
      ...specOf("scatter", {
        x: enc("vesc1_temperature.data"),
        y: [enc("vesc1_current.data"), enc("autonomy_manager_state.state")],
      }),
      align: { base: "vesc1_temperature", method: "nearest", tolerance_s: 3 },
    };
    select(spec);
    fireEvent.click(screen.getByRole("button", { name: "Remove vesc1_temperature.data" }));
    expect(stored(spec.id)?.align).toEqual({
      base: "vesc1_current",
      method: "nearest",
      tolerance_s: 3,
    });
  });

  it("offers only the view's topics as base", () => {
    // a saved view whose base names a topic without fields in the view
    select({
      ...specOf("scatter", { x: enc("vesc1_temperature.data"), y: [enc("vesc1_current.data")] }),
      align: { base: "robot_pose", method: "previous", tolerance_s: null },
    });
    const base = screen.getByRole("combobox", { name: "Base topic" });
    expect([...base.querySelectorAll("option")].map((o) => o.getAttribute("value"))).toEqual([
      "vesc1_temperature",
      "vesc1_current",
    ]);
    expect(base).toHaveValue("vesc1_current");
  });
});
