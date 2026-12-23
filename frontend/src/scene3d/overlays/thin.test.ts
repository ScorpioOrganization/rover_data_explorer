import { describe, expect, it } from "vitest";
import { thinPath } from "./thin";

const samples = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("thinPath", () => {
  it("leaves a path below the cap as it is", () => {
    expect(thinPath(samples(5), 5)).toEqual([[0, 1, 2, 3, 4]]);
    expect(thinPath([], 5)).toEqual([]);
  });

  it("thins uniformly to the cap and keeps both ends", () => {
    const [strip, ...others] = thinPath(samples(100_000), 20_000);
    expect(others).toEqual([]);
    expect(strip?.length).toBeLessThanOrEqual(20_000);
    expect(strip?.[0]).toBe(0);
    expect(strip?.at(-1)).toBe(99_999);
    const steps = new Set(strip?.slice(1).map((v, i) => v - (strip[i] ?? 0)));
    expect([...steps].sort()).toEqual([5, 6]);
  });

  it("starts a new strip at a null position", () => {
    expect(thinPath([null, 1, 2, null, null, 3, 4, null], 10)).toEqual([
      [1, 2],
      [3, 4],
    ]);
    // the cap counts the points of all strips
    const strips = thinPath([...samples(100), null, ...samples(100)], 10);
    expect(strips).toHaveLength(2);
    expect(strips.flat()).toHaveLength(10);
    expect([strips[0]?.[0], strips[1]?.at(-1)]).toEqual([0, 99]);
  });
});
