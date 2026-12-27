import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { readColoringStyle, useColoring } from "./coloring";

const DEFAULTS = {
  levelMode: "map",
  levelLink: "base_footprint",
  levelOffsetM: 0,
  colorSpeed: 1,
};

const style = (s: Record<string, unknown>) => s as ViewSpec["style"];

describe("colouring settings of a view", () => {
  it("has the look before them without the keys", () => {
    expect(readColoringStyle(style({}))).toEqual(DEFAULTS);
    expect(readColoringStyle(style({ colorMode: "height" }))).toEqual(DEFAULTS);
  });

  it("takes the keys", () => {
    const set = { levelMode: "rover", levelLink: "gps_link", levelOffsetM: -0.5, colorSpeed: 4 };
    expect(readColoringStyle(style(set))).toEqual(set);
  });

  it("takes the default for a value that is none", () => {
    for (const colorSpeed of [0, -1, 0.001, 101, "2", Number.NaN]) {
      expect(readColoringStyle(style({ colorSpeed })).colorSpeed).toBe(1);
    }
    expect(
      readColoringStyle(style({ levelMode: "x", levelLink: "", levelOffsetM: Number.NaN })),
    ).toEqual(DEFAULTS);
  });

  it("takes no offset that the renderer cannot hold", () => {
    expect(readColoringStyle(style({ levelOffsetM: 1e39 })).levelOffsetM).toBe(0);
    expect(readColoringStyle(style({ levelOffsetM: -10001 })).levelOffsetM).toBe(0);
  });

  it("is posted to the render worker once that is ready, and after a change", () => {
    const post = vi.fn();
    const view = renderHook(
      (p: { status: "loading" | "ready"; s: Record<string, unknown> }) =>
        useColoring({ style: p.s } as unknown as ViewSpec, { status: p.status, post }),
      { initialProps: { status: "loading", s: {} } },
    );
    expect(post).not.toHaveBeenCalled();
    view.rerender({ status: "ready", s: {} });
    expect(post).toHaveBeenLastCalledWith({
      type: "coloring",
      followsRover: false,
      offsetM: 0,
      speed: 1,
    });
    view.rerender({ status: "ready", s: { levelMode: "rover", levelOffsetM: 2, colorSpeed: 3 } });
    expect(post).toHaveBeenLastCalledWith({
      type: "coloring",
      followsRover: true,
      offsetM: 2,
      speed: 3,
    });
    expect(post).toHaveBeenCalledTimes(2);
  });
});
