// The rde.* schema metadata of a query result (interfaces.md "Query result layouts").
import type { Table } from "apache-arrow";

export interface ResultMeta {
  /** rde.kind, the view kind of the result. */
  kind: string;
  /** rde.downsampled: the rows are bucket aggregates, not samples. */
  downsampled: boolean;
  /** rde.base_entry, the entry the result is aligned on (empty for a time series). */
  baseEntry: string;
  rowsInWindow: number;
  rowsAfterConditions: number;
  /** rde.unmatched_series: series with no sample within the alignment tolerance. */
  unmatchedSeries: string[];
  /** rde.split_values_left_out: values of a time series split beyond the ones it draws. */
  splitValuesLeftOut: number;
  /** rde.failed_conditions: ids of conditions left out because they could not be evaluated. */
  failedConditions: string[];
  /** rde.bucket_ns, the width of a downsampling bucket. */
  bucketNs: number;
  /** rde.truncated (Table): more rows than the server sends. */
  truncated: boolean;
  totalRows: number;
}

function num(text: string | undefined): number {
  if (text === undefined || text.trim() === "") return 0;
  const n = Number(text);
  return Number.isFinite(n) ? n : 0;
}

function list(text: string | undefined): string[] {
  if (text === undefined) return [];
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Reads the metadata of a result; a missing or unreadable key gives 0, false, [] or "". */
export function parseResultMeta(t: Table): ResultMeta {
  const m = t.schema.metadata;
  const get = (key: string) => m.get(`rde.${key}`);
  return {
    kind: get("kind") ?? "",
    downsampled: get("downsampled") === "true",
    baseEntry: get("base_entry") ?? "",
    rowsInWindow: num(get("rows_in_window")),
    rowsAfterConditions: num(get("rows_after_conditions")),
    unmatchedSeries: list(get("unmatched_series")),
    splitValuesLeftOut: num(get("split_values_left_out")),
    failedConditions: list(get("failed_conditions")),
    bucketNs: num(get("bucket_ns")),
    truncated: get("truncated") === "true",
    totalRows: num(get("total_rows")),
  };
}
