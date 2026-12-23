import { describe, expect, it } from "vitest";
import { fakeR3v } from "../../test/fakeR3v";
import { viridis } from "../colors";
import { FLAT_COLOR, GRAY, pathColors, Strips } from "./strips";

describe("path colors", () => {
  it("maps the minimum of the field to viridis(0) and the maximum to viridis(1)", () => {
    expect(pathColors([4, 2, 3])).toEqual([viridis(1), viridis(0), viridis(0.5)]);
    // one value only has no scale
    expect(pathColors([7, 7])).toEqual([viridis(0), viridis(0)]);
  });

  it("uses a flat color when no field is chosen", () => {
    expect(pathColors(null)).toEqual([FLAT_COLOR]);
  });

  it("colors null samples gray", () => {
    expect(pathColors([0, null, NaN, 1])).toEqual([viridis(0), GRAY, GRAY, viridis(1)]);
    expect(pathColors([null])).toEqual([GRAY]);
  });
});

describe("strips", () => {
  const line = (n: number) => ({
    points: Array.from({ length: n }, (_, i) => [i, 0, 0] as [number, number, number]),
    colors: [FLAT_COLOR],
    width_px: 2,
    depth_test: false,
  });

  it("updates the strips it has, creates the missing ones and removes the rest", () => {
    const { renderer } = fakeR3v();
    const strips = new Strips(renderer);
    strips.draw([line(2), line(3)]);
    strips.draw([line(4)]);
    expect(renderer.create_line_strip).toHaveBeenCalledTimes(2);
    expect(renderer.update_line_strip).toHaveBeenCalledWith(0, line(4));
    expect(renderer.remove_line_strip.mock.calls).toEqual([[1]]);
    strips.draw([]);
    expect(renderer.remove_line_strip.mock.calls).toEqual([[1], [0]]);
  });
});
