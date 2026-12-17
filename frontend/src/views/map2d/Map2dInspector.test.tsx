import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec } from "../../model/viewSpec";
import { TEST_SCHEMA } from "../common2d";
import { heatmapMark, pathMark } from "../marks2d";
import { map2dType } from "./index";
import { defaults } from "./defaults";
import { Map2dInspector } from "./Map2dInspector";

const ctx = makeSchemaContext(TEST_SCHEMA);

function show(spec: ViewSpec) {
  const onChange = vi.fn<(next: ViewSpec) => void>();
  function Host() {
    const [s, set] = useState(spec);
    return (
      <Map2dInspector
        spec={s}
        ctx={ctx}
        onChange={(next) => {
          onChange(next);
          set(next);
        }}
      />
    );
  }
  render(<Host />);
  return () => onChange.mock.lastCall?.[0] as ViewSpec;
}
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("Map2dInspector", () => {
  it("switches between path and heatmap with its cell size and aggregation", () => {
    const last = show(addFieldToSpec(defaults(ctx), "vesc1_current.data", "color"));
    expect(screen.queryByLabelText("Cell size (m)")).toBeNull();
    type("Draw as", "heatmap");
    expect(last().encodings.x?.bin).toEqual({ width: 2 });
    expect(last().encodings.y[0]?.bin).toEqual({ width: 2 });
    expect(last().encodings.color?.aggregate).toBe("mean");
    type("Cell size (m)", "0.5");
    expect(last().encodings.y[0]?.bin).toEqual({ width: 0.5 });
    type("Cell size (m)", "0");
    expect(last().encodings.y[0]?.bin).toEqual({ width: 0.5 });
    type("Aggregation", "max");
    expect(last().encodings.color?.aggregate).toBe("max");
    type("Minimum samples per cell", "3");
    expect(last().style).toMatchObject({ min_count: 3 });
    type("Draw as", "path");
    expect(last().encodings.x?.bin).toBeNull();
    expect(last().encodings.y[0]?.bin).toBeNull();
    expect(last().encodings.color?.aggregate).toBeNull();
  });

  it("draws as a heatmap with the same base as the Heatmap mark", () => {
    const path = pathMark.apply(addFieldToSpec(defaults(ctx), "vesc1_current.data", "color"), ctx);
    expect(path.align?.base).toBe("robot_pose");
    const last = show(path);
    type("Draw as", "heatmap");
    expect(last()).toEqual(heatmapMark.apply(path, ctx));
    expect(last().align?.base).toBe("vesc1_current");
    type("Draw as", "path");
    expect(last().align?.base).toBe("robot_pose");
  });

  it("shows an overlay of a topic the session lacks as off", () => {
    const gone = {
      id: "gone",
      kind: "points",
      label: "gone",
      x: "gone.position.x",
      y: "gone.position.y",
      visible: true,
    };
    show({ ...defaults(ctx), style: { overlays: [gone] } });
    const box = screen.getByRole("checkbox", { name: /gone/ });
    expect(box).not.toBeChecked();
    expect(box).toBeDisabled();
    expect(box.closest("label")).toHaveTextContent("not in this session");
  });

  it("says why a colour range is not used and that Time counts in seconds", () => {
    const last = show(defaults(ctx));
    // the default map is coloured by Time
    expect(screen.getByText(/seconds since the start of the session/i)).toBeInTheDocument();
    expect(screen.queryByText(/must be below/i)).toBeNull();
    type("Colour min", "20");
    type("Colour max", "10");
    expect(screen.getByText(/must be below/i)).toBeInTheDocument();
    type("Colour max", "30");
    expect(screen.queryByText(/must be below/i)).toBeNull();
    expect(last().style).toMatchObject({ color_range: [20, 30] });
  });

  it("switches overlays and the robot", () => {
    const last = show(defaults(ctx));
    const goal = screen.getByRole("checkbox", { name: /path_planner_set_goal/ });
    expect(goal).toBeChecked();
    fireEvent.click(goal);
    const overlays = (last().style as { overlays: { id: string; visible: boolean }[] }).overlays;
    expect(overlays.map((o) => [o.id, o.visible])).toEqual([
      ["path_planner_set_goal", false],
      ["path_planner_path__poses", true],
    ]);
    expect(goal).not.toBeChecked();
    fireEvent.click(screen.getByRole("switch", { name: /robot/i }));
    expect(last().style).toMatchObject({ robot: false });
  });

  it("edits, adds and removes markers", () => {
    const last = show(defaults(ctx));
    expect(screen.getByLabelText("Label of marker 1")).toHaveValue("Base");
    type("X of marker 1", "-2.5");
    expect(last().style).toMatchObject({ markers: [{ label: "Base", x: -2.5, y: 0 }] });
    fireEvent.click(screen.getByRole("button", { name: "Add marker" }));
    type("Label of marker 2", "Rock");
    expect((last().style as { markers: unknown[] }).markers[1]).toMatchObject({ label: "Rock" });
    fireEvent.click(screen.getByRole("button", { name: "Remove marker 1" }));
    expect((last().style as { markers: unknown[] }).markers).toHaveLength(1);
  });

  it("takes a colour range only when both ends are valid", () => {
    const last = show(defaults(ctx));
    type("Colour min", "-90");
    expect(last()?.style).not.toMatchObject({ color_range: expect.anything() });
    type("Colour max", "-60");
    expect(last().style).toMatchObject({ color_range: [-90, -60] });
    type("Colour min", "");
    expect(last().style).toMatchObject({ color_range: null });
  });
});

describe("map2dType", () => {
  it("shelves take what a map can draw", () => {
    const spec = defaults(ctx);
    const takes = (id: string, field: string) =>
      map2dType.shelves.find((s) => s.id === id)?.accepts(field, ctx, spec);
    expect(map2dType.shelves.map((s) => s.id)).toEqual(["x", "y", "color", "filter", "tooltip"]);
    expect(map2dType).toMatchObject({ kind: "map2d", help: "view.map2d", marks: [] });
    expect(takes("x", "probe.x")).toBe(true);
    expect(takes("x", "@time")).toBe("map2d.refuse.axis");
    expect(takes("y", "autonomy_manager_state.state")).toBe("map2d.refuse.axis");
    expect(takes("color", "@time")).toBe(true);
    expect(takes("color", "autonomy_manager_state.state")).toBe(true);
    expect(takes("color", "routerboard_base_link_2_4ghz.interface")).toBe("map2d.refuse.color");
    expect(takes("tooltip", "is_path_follower_enabled.data")).toBe(true);
    expect(takes("tooltip", "@time")).toBe("map2d.refuse.value");
    expect(takes("filter", "@time")).toBe(true);
  });
});
