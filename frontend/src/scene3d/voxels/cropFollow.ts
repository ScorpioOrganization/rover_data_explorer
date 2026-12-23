// The full detail crop box follows the robot.
import type { Table } from "apache-arrow";
import { numCol } from "../../views/common2d/arrow";
import type { Vec3 } from "../protocol";
import type { CropBox } from "./lod";

/**
 * Whether the robot left the inner part of the box, so the box has to move. `margin` is the part
 * of the edge that is not the inner part: 0.25 keeps the box while the robot is in its inner
 * 75 percent.
 */
export function needsRefetch(current: CropBox, robot: Vec3, margin: number): boolean {
  return ([0, 1, 2] as const).some((axis) => {
    const [min, max] = [current.min[axis], current.max[axis]];
    const reach = ((max - min) / 2) * (1 - margin);
    return Math.abs(robot[axis] - (min + max) / 2) > reach;
  });
}

type Columns = Record<"t" | "x" | "y" | "z", (number | null)[]>;

// The playhead reads the same track many times, so its columns are read once.
const cache = new WeakMap<Table, Columns>();

function columnsOf(track: Table): Columns {
  let c = cache.get(track);
  if (!c) {
    c = {
      t: numCol(track, "t_ns"),
      x: numCol(track, "x"),
      y: numCol(track, "y"),
      z: numCol(track, "z"),
    };
    cache.set(track, c);
  }
  return c;
}

/**
 * The last pose of `track` (fetchScenePose, times ascending) not after `ns`, however old it is, in
 * the renderer's world; without a time the last one of the track. Null before the first pose.
 */
export function positionAt(track: Table, ns: number | null): Vec3 | null {
  const { t, x, y, z } = columnsOf(track);
  let [low, high] = [0, t.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (ns === null || (t[mid] ?? Infinity) <= ns) low = mid + 1;
    else high = mid;
  }
  const [px, py, pz] = [x[low - 1], y[low - 1], z[low - 1]];
  if (typeof px !== "number" || typeof py !== "number" || typeof pz !== "number") return null;
  // ROS (x, y, z), Z up, is (x, z, -y) there
  return [px, pz, -py];
}
