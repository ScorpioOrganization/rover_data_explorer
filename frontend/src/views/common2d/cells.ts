// Binned results (map heatmap, bar, histogram) as plain cells.
import type { Table } from "apache-arrow";
import type { TFunction } from "i18next";
import { numCol, strCol } from "./arrow";

/** One bin of a binned result; y0 and y1 are null for a 1D result (bar, histogram). */
export interface Cell {
  x0: number;
  x1: number;
  y0: number | null;
  y1: number | null;
  value: number;
  count: number;
  split: string | null;
  label: string | null;
}

/**
 * One Cell per row of a binned result (columns x0, x1, y0, y1, value, count, split, label), rows
 * with a count below `minCount` (default 0, so none) left out. The server sends no empty bins and
 * this adds none.
 */
export function cellsFromTable(t: Table, minCount = 0): Cell[] {
  const x0 = numCol(t, "x0");
  const x1 = numCol(t, "x1");
  const y0 = numCol(t, "y0");
  const y1 = numCol(t, "y1");
  const value = numCol(t, "value");
  const count = numCol(t, "count");
  const split = strCol(t, "split");
  const label = strCol(t, "label");
  const cells: Cell[] = [];
  for (let i = 0; i < t.numRows; i++) {
    const n = count[i] ?? 0;
    if (n < minCount) continue;
    cells.push({
      x0: x0[i] ?? NaN,
      x1: x1[i] ?? NaN,
      y0: y0[i] ?? null,
      y1: y1[i] ?? null,
      value: value[i] ?? NaN,
      count: n,
      split: split[i] ?? null,
      label: label[i] ?? null,
    });
  }
  return cells;
}

/** The server's split value of the series beyond the series limit (interfaces.md, M3.3). */
export const OTHER_SPLIT = "__other__";

/** Name of a split value: no split is "", the overflow split reads "Other", else the value. */
export function splitName(split: string | null, t: TFunction): string {
  if (split === null) return "";
  return split === OTHER_SPLIT ? t("common2d.other") : split;
}

/** The split values in a fixed order: by name (numbers by value), then the rest, then no value. */
export function splitOrder(values: Set<string | null>): (string | null)[] {
  const rank = (v: string | null) => (v === null ? 2 : v === OTHER_SPLIT ? 1 : 0);
  return [...values].sort(
    (a, b) => rank(a) - rank(b) || (a ?? "").localeCompare(b ?? "", undefined, { numeric: true }),
  );
}
