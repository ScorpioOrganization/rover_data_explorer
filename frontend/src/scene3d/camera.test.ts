import { describe, expect, it } from "vitest";
import { DEFAULT_CAMERA, MIN_DISTANCE, orbit, pan, zoom } from "./camera";

describe("camera", () => {
  it("orbit keeps pitch within plus or minus 89 degrees", () => {
    expect(orbit(DEFAULT_CAMERA, 0, 100_000).pitchDeg).toBe(89);
    expect(orbit(DEFAULT_CAMERA, 0, -100_000).pitchDeg).toBe(-89);
  });

  it("orbit turns the yaw and leaves target and distance", () => {
    const turned = orbit(DEFAULT_CAMERA, 10, 0);
    expect(turned.yawDeg).not.toBe(DEFAULT_CAMERA.yawDeg);
    expect(turned.target).toEqual(DEFAULT_CAMERA.target);
    expect(turned.distance).toBe(DEFAULT_CAMERA.distance);
  });

  it("zoom never goes below the minimum distance", () => {
    expect(zoom(DEFAULT_CAMERA, 1e-9).distance).toBe(MIN_DISTANCE);
    expect(zoom(DEFAULT_CAMERA, 2).distance).toBe(DEFAULT_CAMERA.distance * 2);
  });

  it("pan moves the target against the drag, by what a pixel spans at the target", () => {
    const front = { ...DEFAULT_CAMERA, distance: 10, yawDeg: 0, pitchDeg: 0 };
    const perPx = (2 * 10 * Math.tan(Math.PI / 8)) / 500;
    const moved = pan(front, 100, 50, 500);
    expect(moved.target[0]).toBeCloseTo(-100 * perPx);
    expect(moved.target[1]).toBeCloseTo(50 * perPx);
    expect(moved.target[2]).toBeCloseTo(0);
    expect(moved.distance).toBe(10);
  });

  it("pan follows the turned camera", () => {
    const side = { ...DEFAULT_CAMERA, distance: 10, yawDeg: 90, pitchDeg: 0 };
    const moved = pan(side, 100, 0, 500);
    expect(moved.target[0]).toBeCloseTo(0);
    expect(moved.target[2]).toBeGreaterThan(0);
  });

  it("pan from straight above moves over the ground", () => {
    const above = { ...DEFAULT_CAMERA, distance: 10, yawDeg: 0, pitchDeg: 89 };
    const moved = pan(above, 0, 100, 500);
    expect(moved.target[2]).toBeLessThan(0);
    expect(Math.abs(moved.target[1])).toBeLessThan(Math.abs(moved.target[2]) / 10);
  });
});
