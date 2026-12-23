import { describe, expect, it } from "vitest";
import { arrowTable, f64, i64, u32 } from "../../test/arrow";
import { poseAt } from "./pose";

const S = 1e9;
const track = arrowTable({
  t_ns: i64([S, 2 * S, 10 * S]),
  x: f64([1, 2, 3]),
  y: f64([4, 5, 6]),
  z: f64([0, 0, 0.5]),
  qx: f64([0, null, 0]),
  qy: f64([0, null, 0]),
  qz: f64([0, null, 1]),
  qw: f64([1, null, 0]),
  segment: u32([0, 0, 1]),
});

describe("robot pose", () => {
  it("is the last sample not after the playhead", () => {
    expect(poseAt(track, 2 * S, S)).toEqual({ linear: [2, 5, 0], rotational: [0, 0, 0, 1] });
    expect(poseAt(track, 10 * S, S)).toEqual({ linear: [3, 6, 0.5], rotational: [0, 0, 1, 0] });
  });

  it("is none before the first sample and after the hold", () => {
    expect(poseAt(track, S - 1000, S)).toBeNull();
    expect(poseAt(track, 3 * S + 1000, S)).toBeNull();
    expect(poseAt(track, 11 * S, S)).not.toBeNull();
    expect(poseAt(track, 12 * S, S)).toBeNull();
  });

  it("stays between two samples of one segment, however far apart", () => {
    expect(poseAt(track, 1.9 * S, 1)).not.toBeNull();
    expect(poseAt(track, 9 * S, S)).toBeNull();
  });
});
