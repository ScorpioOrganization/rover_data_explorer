import { describe, expect, it } from "vitest";
import type { Vec3 } from "../protocol";
import { unprojectRay } from "./unproject";

// r3v.OrbitCamera([0, 0, 0], 15, 45, 35).with_clip_planes(0.1, 2000).get_state(2): view_proj
// (columns), position and forward
const VIEW_PROJ = [
  [0.8535533547, -0.9791561961, -0.5792569518, -0.5792279243],
  [0, 1.9776077271, -0.5736051798, -0.5735764503],
  [-0.8535533547, -0.9791561961, -0.5792569518, -0.5792279243],
  [0, 0, 14.9007463455, 15],
];
const POSITION: Vec3 = [8.688419342, 8.6036472321, 8.688419342];
const FORWARD: Vec3 = [-0.5792279243, -0.5735764503, -0.5792279243];

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalized = (v: Vec3) => v.map((c) => c / Math.hypot(...v)) as Vec3;
const close = (actual: Vec3, expected: Vec3, digits = 4) =>
  expected.forEach((c, i) => expect(actual[i]).toBeCloseTo(c, digits));

describe("unprojectRay", () => {
  it("the center pixel gives the camera forward direction", () => {
    const { origin, dir } = unprojectRay(VIEW_PROJ, [0, 0]);
    close(dir, FORWARD);
    // on the near plane
    close(origin, POSITION.map((p, i) => p + 0.1 * (FORWARD[i] ?? 0)) as Vec3, 3);
  });

  it("a corner pixel gives a ray inside the frustum", () => {
    // the camera has a vertical field of view of 45 degrees
    const half = Math.tan(Math.PI / 8);
    const right = normalized([-FORWARD[2], 0, FORWARD[0]]);
    const up: Vec3 = [
      right[1] * FORWARD[2] - right[2] * FORWARD[1],
      right[2] * FORWARD[0] - right[0] * FORWARD[2],
      right[0] * FORWARD[1] - right[1] * FORWARD[0],
    ];
    const { dir } = unprojectRay(VIEW_PROJ, [1, 1]);
    close(dir, normalized(FORWARD.map((f, i) => f + half * (2 * right[i]! + up[i]!)) as Vec3));
    expect(dot(dir, FORWARD)).toBeGreaterThan(0.6);
  });
});
