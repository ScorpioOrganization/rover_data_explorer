import { describe, expect, it } from "vitest";
import { nearestRow } from "./nearest";

const times = Float64Array.from([10, 20, 30, 40, 50]);

describe("nearestRow", () => {
  it("binary searches rows in ascending time order", () => {
    const order = [0, 1, 2, 3, 4];
    expect(nearestRow(times, order, 24, 1)).toBe(1);
    expect(nearestRow(times, order, 26, 1)).toBe(2);
    expect(nearestRow(times, order, 25, 1)).toBe(1); // a tie takes the earlier row
    expect(nearestRow(times, order, -5, 1)).toBe(0);
    expect(nearestRow(times, order, 99, 1)).toBe(4);
  });

  it("binary searches rows in descending time order", () => {
    const order = [4, 3, 2, 1, 0];
    expect(nearestRow(times, order, 24, -1)).toBe(3);
    expect(nearestRow(times, order, 49, -1)).toBe(0);
    expect(nearestRow(times, order, 0, -1)).toBe(4);
  });

  it("scans rows in any other order, and skips rows of a filter", () => {
    expect(nearestRow(times, [3, 0, 4, 2], 31, 0)).toBe(3);
    expect(nearestRow(times, [0, 4], 31, 1)).toBe(1);
    expect(nearestRow(times, [], 31, 1)).toBeNull();
  });
});
