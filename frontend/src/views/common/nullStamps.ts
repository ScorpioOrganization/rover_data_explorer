// The rows a result leaves out because their header stamp is null.
import type { Table } from "apache-arrow";

/** rde.null_stamp_rows of a result: rows left out per series because their stamp is null. */
export function nullStampRows(table: Table | null): { count: number; series: string[] } {
  const text = table?.schema.metadata.get("rde.null_stamp_rows");
  if (!text) return { count: 0, series: [] };
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { count: 0, series: [] };
    }
    let count = 0;
    const series: string[] = [];
    for (const [name, n] of Object.entries(parsed)) {
      if (typeof n === "number" && n > 0) {
        count += n;
        series.push(name);
      }
    }
    return { count, series };
  } catch {
    return { count: 0, series: [] };
  }
}
