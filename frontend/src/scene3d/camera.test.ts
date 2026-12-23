import { describe, expect, it } from "vitest";
import { DEFAULT_CAMERA, MIN_DISTANCE, orbit, zoom } from "./camera";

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
});
