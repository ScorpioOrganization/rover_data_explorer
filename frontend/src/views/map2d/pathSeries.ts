// The rows of point results (docs/query/points.md) as the map draws them.
import type { Table } from "apache-arrow";
import { numCol } from "../common2d";

/** The columns of a point result. */
export interface PointColumns {
  x: (number | null)[];
  y: (number | null)[];
  color: (number | null)[];
  segment: (number | null)[];
  t: (number | null)[];
}

// The playhead reads the same table many times a second, so its columns are read once.
const cache = new WeakMap<Table, PointColumns>();

export function pointColumns(t: Table): PointColumns {
  let c = cache.get(t);
  if (!c) {
    c = {
      x: numCol(t, "x"),
      y: numCol(t, "y"),
      color: t.getChild("color") ? numCol(t, "color") : new Array<null>(t.numRows).fill(null),
      segment: numCol(t, "segment"),
      t: numCol(t, "t_ns"),
    };
    cache.set(t, c);
  }
  return c;
}

/** [x, y, color] per row, with [null, null, null] where a new segment starts (no line there). */
export function pathSeriesData(t: Table): (number | null)[][] {
  const c = pointColumns(t);
  const out: (number | null)[][] = [];
  for (let i = 0; i < t.numRows; i++) {
    if (i > 0 && c.segment[i] !== c.segment[i - 1]) out.push([null, null, null]);
    out.push([c.x[i] ?? null, c.y[i] ?? null, c.color[i] ?? null]);
  }
  return out;
}

/**
 * The last row at or before `ns`, -1 without one. Times are doubles exact to 256 ns, so they are
 * only compared with <=.
 */
export function rowAt(c: PointColumns, ns: number): number {
  let best = -1;
  let bestT = -Infinity;
  for (let i = 0; i < c.t.length; i++) {
    const t = c.t[i];
    if (t !== null && t !== undefined && t <= ns && t >= bestT) {
      best = i;
      bestT = t;
    }
  }
  return best;
}

/** The newest message of a path topic at the playhead: the segment of the last row before it. */
export function latestPolyline(t: Table, playheadNs: number): [number, number][] {
  const c = pointColumns(t);
  const last = rowAt(c, playheadNs);
  if (last < 0) return [];
  const out: [number, number][] = [];
  for (let i = 0; i < t.numRows; i++) {
    const [x, y] = [c.x[i], c.y[i]];
    if (c.segment[i] === c.segment[last] && typeof x === "number" && typeof y === "number") {
      out.push([x, y]);
    }
  }
  return out;
}
