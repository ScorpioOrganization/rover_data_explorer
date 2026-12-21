import { describe, expect, it } from "vitest";
import { tableFromIPC } from "apache-arrow";
import { arrowBytes, arrowTable, f64 } from "../test/arrow";
import { parseResultMeta } from "./resultMeta";

describe("resultMeta", () => {
  it("reads every rde.* key and defaults missing ones", () => {
    const full = arrowTable(
      { v: f64([1]) },
      {
        "rde.kind": "table",
        "rde.downsampled": "true",
        "rde.base_entry": "robot_pose",
        "rde.rows_in_window": "1200",
        "rde.rows_after_conditions": "800",
        "rde.unmatched_series": '["vesc1_temperature.data"]',
        "rde.split_values_left_out": "585",
        "rde.failed_conditions": '["c1"]',
        "rde.bucket_ns": "500000000",
        "rde.truncated": "true",
        "rde.total_rows": "250000",
      },
    );
    expect(parseResultMeta(tableFromIPC(arrowBytes(full)))).toEqual({
      kind: "table",
      downsampled: true,
      baseEntry: "robot_pose",
      rowsInWindow: 1200,
      rowsAfterConditions: 800,
      unmatchedSeries: ["vesc1_temperature.data"],
      splitValuesLeftOut: 585,
      failedConditions: ["c1"],
      bucketNs: 500000000,
      truncated: true,
      totalRows: 250000,
    });
    const empty = arrowTable({ v: f64([1]) });
    expect(parseResultMeta(empty)).toEqual({
      kind: "",
      downsampled: false,
      baseEntry: "",
      rowsInWindow: 0,
      rowsAfterConditions: 0,
      unmatchedSeries: [],
      splitValuesLeftOut: 0,
      failedConditions: [],
      bucketNs: 0,
      truncated: false,
      totalRows: 0,
    });
  });

  it("reads bad values as the defaults", () => {
    const bad = arrowTable(
      { v: f64([1]) },
      {
        "rde.downsampled": "yes",
        "rde.rows_in_window": "many",
        "rde.unmatched_series": "[not json",
        "rde.total_rows": "",
      },
    );
    const meta = parseResultMeta(bad);
    expect(meta.downsampled).toBe(false);
    expect(meta.rowsInWindow).toBe(0);
    expect(meta.unmatchedSeries).toEqual([]);
    expect(meta.totalRows).toBe(0);
  });
});
