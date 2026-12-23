// Colours of the 3D scene as the renderer takes them: sRGB between 0 and 1.
import { VIRIDIS } from "../views/common2d/colors";
import type { Vec3 } from "./protocol";

const STOPS: Vec3[] = VIRIDIS.map((hex) => {
  const channel = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return [channel(1), channel(3), channel(5)];
});

/** The viridis colour at t, linear between the stops; t is clamped to 0..1 (NaN is 0). */
export function viridis(t: number): Vec3 {
  const at = (Number.isNaN(t) ? 0 : Math.min(1, Math.max(0, t))) * (STOPS.length - 1);
  const i = Math.min(Math.floor(at), STOPS.length - 2);
  const a = STOPS[i] as Vec3;
  const b = STOPS[i + 1] as Vec3;
  const mix = (k: 0 | 1 | 2) => a[k] + (b[k] - a[k]) * (at - i);
  return [mix(0), mix(1), mix(2)];
}
