import { describe, expect, it } from "vitest";
import { equalScaleRanges, niceWidth, scaleBar, type Bounds } from "./scale";

describe("niceWidth", () => {
  it("rounds up to 1, 2 or 5 times a power of ten", () => {
    expect([2, 2.1, 0.37, 5, 0.055].map(niceWidth)).toEqual([2, 5, 0.5, 5, 0.1]);
  });

  it("handles large values and exact powers of ten", () => {
    expect([1, 10, 11, 1234, 0.1].map(niceWidth)).toEqual([1, 10, 20, 2000, 0.1]);
  });

  it("gives 1 for a value that is no positive number", () => {
    expect([0, -3, NaN, Infinity].map(niceWidth)).toEqual([1, 1, 1, 1]);
  });
});

describe("equalScaleRanges", () => {
  it("gives both axes the same metres per pixel", () => {
    expect(equalScaleRanges({ x: [0, 10], y: [0, 5] }, 200, 200)).toEqual({
      x: [-0.5, 10.5],
      y: [-3, 8],
    });
  });

  it("widens x for a wide box", () => {
    const r = equalScaleRanges({ x: [0, 10], y: [0, 10] }, 400, 200, 0);
    expect(r.y).toEqual([0, 10]);
    expect(r.x).toEqual([-5, 15]);
  });

  it("keeps a single point finite", () => {
    const r = equalScaleRanges({ x: [3, 3], y: [4, 4] }, 100, 100);
    expect(r.x[1] - r.x[0]).toBeGreaterThan(0);
    expect(r.x[1] - r.x[0]).toBeCloseTo(r.y[1] - r.y[0]);
    expect((r.x[0] + r.x[1]) / 2).toBeCloseTo(3);
  });

  it("gives a 1 m box for bounds that are not finite", () => {
    const empty = { x: [Infinity, -Infinity], y: [Infinity, -Infinity] } as Bounds;
    expect(equalScaleRanges(empty, 100, 100)).toEqual({ x: [-0.5, 0.5], y: [-0.5, 0.5] });
    expect(equalScaleRanges({ x: [0, NaN], y: [0, 1] }, 100, 100).x).toEqual([-0.5, 0.5]);
  });

  it("returns the padded bounds for a box without size", () => {
    expect(equalScaleRanges({ x: [0, 10], y: [0, 10] }, 0, 100, 0)).toEqual({
      x: [0, 10],
      y: [0, 10],
    });
  });
});

describe("scaleBar", () => {
  it("picks the largest nice length that fits", () => {
    const s = scaleBar(0.055);
    expect(s.metres).toBe(5);
    expect(s.px).toBeCloseTo(90.909, 2);
  });

  it("honours maxPx", () => {
    const s = scaleBar(1, 30);
    expect(s.metres).toBe(20);
    expect(s.px).toBe(20);
  });

  it("works for tiny scales", () => {
    const s = scaleBar(0.0004);
    expect(s.metres).toBe(0.02);
    expect(s.px).toBeCloseTo(50, 6);
  });

  it("gives an empty bar for a scale that is no positive number", () => {
    expect(scaleBar(0)).toEqual({ metres: 0, px: 0 });
    expect(scaleBar(NaN)).toEqual({ metres: 0, px: 0 });
  });
});
