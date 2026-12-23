// Where the robot is at the playhead, from the track of GET .../scene/pose.
import type { Table } from "apache-arrow";
import { isHeld } from "../../views/map2d/hold";
import { numCol } from "../../views/common2d/arrow";
import type { Pose } from "../worker/rendererApi";

/** Added to the end of a window of poses: it is half open and times are doubles. */
export const AFTER_END_NS = 1024;

const COLUMNS = ["t_ns", "x", "y", "z", "qx", "qy", "qz", "qw", "segment"] as const;
type Columns = Record<(typeof COLUMNS)[number], (number | null)[]>;

// The playhead reads the same track many times, so its columns are read once.
const cache = new WeakMap<Table, Columns>();

function columnsOf(track: Table): Columns {
  let c = cache.get(track);
  if (!c) {
    c = Object.fromEntries(COLUMNS.map((name) => [name, numCol(track, name)])) as Columns;
    cache.set(track, c);
  }
  return c;
}

/** The index of the last sample not after `ns` (times ascending), -1 before the first one. */
function lastAt(c: Columns, rows: number, ns: number): number {
  let [low, high] = [0, rows];
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((c.t_ns[mid] ?? Infinity) <= ns) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

/** The time of the last sample not after `ns`, null before the first one. */
export function sampleNs(track: Table, ns: number): number | null {
  const c = columnsOf(track);
  return c.t_ns[lastAt(c, track.numRows, ns)] ?? null;
}

/**
 * The pose in the ROS map frame of the last sample not after `ns` (times ascending); null before
 * the first one and, as on Map 2D, when the topic was silent for longer than `holdNs`.
 */
export function poseAt(track: Table, ns: number, holdNs: number): Pose | null {
  const c = columnsOf(track);
  const i = lastAt(c, track.numRows, ns);
  const [time, x, y, z] = [c.t_ns[i], c.x[i], c.y[i], c.z[i]];
  if (typeof time !== "number" || typeof x !== "number" || typeof y !== "number") return null;
  const continues = i + 1 < track.numRows && c.segment[i + 1] === c.segment[i];
  if (!isHeld(time, ns, holdNs, continues)) return null;
  const q = [c.qx[i], c.qy[i], c.qz[i], c.qw[i]];
  const length = Math.hypot(...q.map((v) => v ?? 0));
  // a topic without an orientation, or a zero quaternion
  const rotational =
    q.every((v) => typeof v === "number") && length > 0
      ? (q.map((v) => (v as number) / length) as Pose["rotational"])
      : ([0, 0, 0, 1] as Pose["rotational"]);
  return { linear: [x, y, z ?? 0], rotational };
}
