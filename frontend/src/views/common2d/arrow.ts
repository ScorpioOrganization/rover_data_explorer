// Reading the columns of a query result for the 2D views. Unlike data/arrow.ts `numberColumn`
// (null as NaN, a Float64Array) these keep null as null, which the cells and the layers need.
import type { Table } from "apache-arrow";

function column(t: Table, name: string) {
  const col = t.getChild(name);
  if (!col) throw new Error(`no column ${name}`);
  return col;
}

/**
 * A numeric column as numbers, null kept as null. Int64 and UInt64 values arrive as bigint
 * (apache-arrow 21) and become numbers (ns times near 1.8e18 lose at most 256 ns). Throws when
 * the table has no such column.
 */
export function numCol(t: Table, name: string): (number | null)[] {
  const col = column(t, name);
  const values = col.toArray() as ArrayLike<number | bigint>;
  const out: (number | null)[] = new Array<number | null>(values.length);
  const hasNulls = col.nullCount > 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = hasNulls && !col.isValid(i) ? null : Number(values[i]);
  }
  return out;
}

/** A Utf8 column, null kept as null. Throws when the table has no such column. */
export function strCol(t: Table, name: string): (string | null)[] {
  const col = column(t, name);
  const out: (string | null)[] = [];
  for (const v of col as Iterable<string | null>) out.push(v ?? null);
  return out;
}

/** A schema metadata value of a result (the rde.* keys); undefined when the key is missing. */
export function tableMeta(t: Table, key: string): string | undefined {
  return t.schema.metadata.get(key);
}
