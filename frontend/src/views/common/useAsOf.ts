import type { Table } from "apache-arrow";
import { useState } from "react";

/**
 * The value that belongs to the result on screen. The previous result stays while the next one
 * loads (useViewData); read with the new encodings or the new window it would show wrong names and
 * numbers. So this returns the `value` (from a memo or a store, not built in every render) the
 * shown `table` came with, until the next table arrives.
 */
export function useAsOf<T>(table: Table | null, loading: boolean, value: T): T {
  const [kept, setKept] = useState({ table, value });
  if (table !== null && loading && table === kept.table) return kept.value;
  if (table !== kept.table || value !== kept.value) setKept({ table, value });
  return value;
}
