import { describe, expect, it } from "vitest";
import { f64, i64, arrowTable } from "../../test/arrow";
import { needsRefetch, positionAt } from "./cropFollow";
import { cropAround } from "./lod";

const box = cropAround([10, 0, -4], 8);

describe("needsRefetch", () => {
  it("is false while the robot is inside the inner 75 percent", () => {
    expect(needsRefetch(box, [10, 0, -4], 0.25)).toBe(false);
    // the inner box reaches 3 m from the centre
    expect(needsRefetch(box, [12.9, -2.9, -1.1], 0.25)).toBe(false);
  });

  it("is true when it leaves it", () => {
    expect(needsRefetch(box, [13.1, 0, -4], 0.25)).toBe(true);
    expect(needsRefetch(box, [10, -3.1, -4], 0.25)).toBe(true);
    expect(needsRefetch(box, [10, 0, -7.1], 0.25)).toBe(true);
  });
});

describe("positionAt", () => {
  const track = arrowTable({
    t_ns: i64([1000, 2000, 3000]),
    x: f64([1, 2, 3]),
    y: f64([10, 20, 30]),
    z: f64([0.1, 0.2, 0.3]),
  });

  it("is the last sample not after the time, in the renderer's world", () => {
    // ROS (x, y, z) is (x, z, -y)
    expect(positionAt(track, 2000)).toEqual([2, 0.2, -20]);
    expect(positionAt(track, 2999)).toEqual([2, 0.2, -20]);
  });

  it("is null before the first sample", () => {
    expect(positionAt(track, 999)).toBeNull();
  });

  it("is the last sample of the session without a time", () => {
    expect(positionAt(track, null)).toEqual([3, 0.3, -30]);
  });
});
