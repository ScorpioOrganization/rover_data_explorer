// Reading Arrow columns as numbers.
import type { Table } from "apache-arrow";

/**
 * A column as a Float64Array: Int64 and UInt64 (BigInt) become numbers (ns times near 1.8e18 lose
 * at most 256 ns), null becomes NaN. Throws when the table has no such column.
 */
export function numberColumn(t: Table, name: string): Float64Array {
  const col = t.getChild(name);
  if (!col) throw new Error(`no column ${name}`);
  const out = new Float64Array(col.length);
  const values = col.toArray() as ArrayLike<number | bigint | null>;
  for (let i = 0; i < out.length; i++) out[i] = Number(values[i] ?? NaN);
  if (col.nullCount > 0) {
    for (let i = 0; i < out.length; i++) if (!col.isValid(i)) out[i] = NaN;
  }
  return out;
}
