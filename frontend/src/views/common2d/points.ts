// Point results (docs/query/points.md) and how to tell them from results of cells.
import type { Table } from "apache-arrow";
import { numCol } from "./arrow";

/** A result of cells (the view bins X or Y); the table decides, not the spec: after a switch the
 * previous result stays until the next one is here. */
export function isBinnedTable(t: Table): boolean {
  return t.getChild("x0") !== null;
}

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
