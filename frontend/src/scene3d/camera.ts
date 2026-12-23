// The orbit camera of the 3D view, in the renderer's Y-up world (meters, degrees).
import type { Vec3 } from "./protocol";

export interface OrbitState {
  target: Vec3;
  distance: number;
  yawDeg: number;
  pitchDeg: number;
}

/** The view a new scene starts with. */
export const DEFAULT_CAMERA: OrbitState = {
  target: [0, 0, 0],
  distance: 15,
  yawDeg: 45,
  pitchDeg: 35,
};

/** Closest the camera comes to its target, in meters. */
export const MIN_DISTANCE = 0.5;
/** Farthest, in meters; the far clip plane of the worker lies beyond it. */
export const MAX_DISTANCE = 1000;
/** The pitch stays this many degrees at most above and below the horizon (no flip at a pole). */
const MAX_PITCH_DEG = 89;
/** Degrees the camera turns per pixel of a drag. */
const DEG_PER_PX = 0.3;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** The camera after a drag of (dx, dy) screen pixels around the target. */
export function orbit(s: OrbitState, dx: number, dy: number): OrbitState {
  return {
    ...s,
    yawDeg: (s.yawDeg - dx * DEG_PER_PX) % 360,
    pitchDeg: clamp(s.pitchDeg + dy * DEG_PER_PX, -MAX_PITCH_DEG, MAX_PITCH_DEG),
  };
}

/** The camera with its distance to the target times `factor`. */
export function zoom(s: OrbitState, factor: number): OrbitState {
  return { ...s, distance: clamp(s.distance * factor, MIN_DISTANCE, MAX_DISTANCE) };
}
