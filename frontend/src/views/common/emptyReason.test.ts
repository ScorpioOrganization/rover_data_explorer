import { describe, expect, it } from "vitest";
import { ApiError } from "../../data/api";
import type { ResultMeta } from "../../data/resultMeta";
import type { Condition } from "../../model/generated/Condition";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { testSchema } from "../../test/fixtures/schema";
import { emptyReason, fixTolerance, removeMissingTopics } from "./emptyReason";

const ctx = makeSchemaContext(testSchema);

function meta(m: Partial<ResultMeta> = {}): ResultMeta {
  return {
    kind: "timeseries",
    downsampled: false,
    baseEntry: "",
    rowsInWindow: 10,
    rowsAfterConditions: 10,
    unmatchedSeries: [],
    splitValuesLeftOut: 0,
    failedConditions: [],
    bucketNs: 0,
    truncated: false,
    totalRows: 0,
    ...m,
  };
}

function withY(...fields: string[]): ViewSpec {
  return fields.reduce((s, f) => addFieldToSpec(s, f), emptyViewSpec());
}

describe("emptyReason", () => {
  it("no fields gives the drag hint", () => {
    expect(emptyReason(emptyViewSpec(), ctx, null, 0, null)).toEqual({ kind: "no_fields" });
    // Time alone names no topic, so the view still has no fields to show
    const timeOnly = addFieldToSpec(emptyViewSpec(), "@time");
    expect(emptyReason(timeOnly, ctx, null, 0, null)).toEqual({ kind: "no_fields" });
  });

  it("errors come first", () => {
    const error = new ApiError(400, "unknown_field", "x");
    expect(emptyReason(emptyViewSpec(), ctx, null, 0, error)).toEqual({ kind: "error", error });
  });

  it("topic missing lists entries not in the schema", () => {
    const spec = withY("vesc1_current.data", "gone_topic.data", "other_gone.value");
    expect(emptyReason(spec, ctx, null, 0, null)).toEqual({
      kind: "topic_missing",
      entries: ["gone_topic", "other_gone"],
    });
    const fixed = removeMissingTopics(spec, ctx);
    expect(fixed.encodings.y.map((e) => e.field)).toEqual(["vesc1_current.data"]);
  });

  it("a filter on a missing topic leaves the chart: the marker and the red chip tell of it", () => {
    const filter = (id: string, expr: Condition["expr"]): Condition => ({
      id,
      expr,
      min_duration_s: null,
      mode: "only",
      enabled: true,
    });
    const area = { x: "gone_pose.x", y: "gone_pose.y", x0: 0, x1: 1, y0: 0, y1: 1 };
    const spec = {
      ...withY("vesc1_current.data"),
      filters: [
        filter("f1", { type: "compare", field: "gone_topic.data", op: ">", value: 1 }),
        filter("f2", { type: "in_area", ...area }),
      ],
    };
    expect(emptyReason(spec, ctx, meta({ failedConditions: ["f1", "f2"] }), 10, null)).toBeNull();
  });

  it("topic has no records: path_planner_cancel_path count 0 gives topic_empty", () => {
    const spec = withY("path_planner_cancel_path.structure_needs_at_least_one_member");
    expect(
      emptyReason(spec, ctx, meta({ rowsInWindow: 0, rowsAfterConditions: 0 }), 0, null),
    ).toEqual({ kind: "topic_empty", entries: ["path_planner_cancel_path"] });
    // with another topic that has records, the view is not empty for that reason
    const mixed = withY(
      "path_planner_cancel_path.structure_needs_at_least_one_member",
      "vesc1_current.data",
    );
    expect(emptyReason(mixed, ctx, meta(), 10, null)).toBeNull();
  });

  it("no data in window when rowsInWindow is 0", () => {
    const spec = withY("vesc1_current.data");
    expect(
      emptyReason(spec, ctx, meta({ rowsInWindow: 0, rowsAfterConditions: 0 }), 0, null),
    ).toEqual({ kind: "no_data" });
    // still loading: no meta, no reason yet
    expect(emptyReason(spec, ctx, null, 0, null)).toBeNull();
  });

  it("all excluded by conditions when rows remain only before conditions", () => {
    const spec = withY("vesc1_current.data");
    expect(
      emptyReason(spec, ctx, meta({ rowsInWindow: 40, rowsAfterConditions: 0 }), 0, null),
    ).toEqual({ kind: "all_excluded" });
    expect(
      emptyReason(spec, ctx, meta({ rowsInWindow: 40, rowsAfterConditions: 3 }), 3, null),
    ).toBeNull();
  });

  it("tolerance too small when a series is unmatched, partial when others have rows", () => {
    const spec = withY("vesc1_current.data", "vesc1_temperature.data");
    const unmatched = meta({ unmatchedSeries: ["vesc1_temperature.data"] });
    expect(emptyReason(spec, ctx, unmatched, 40, null)).toEqual({
      kind: "tolerance_too_small",
      series: ["vesc1_temperature.data"],
      partial: true,
    });
    // every series unmatched: nothing to draw, full empty state
    const all = meta({ unmatchedSeries: ["vesc1_current.data", "vesc1_temperature.data"] });
    expect(emptyReason(spec, ctx, all, 40, null)).toMatchObject({ partial: false });
    // no rows at all
    expect(emptyReason(spec, ctx, unmatched, 0, null)).toMatchObject({ partial: false });
  });

  it("fix for tolerance resets a custom tolerance, else switches to nearest", () => {
    const spec = withY("vesc1_current.data", "vesc1_temperature.data");
    const custom: ViewSpec = {
      ...spec,
      align: { base: "vesc1_current", method: "previous", tolerance_s: 0.1 },
    };
    expect(fixTolerance(custom, ctx).align).toEqual({
      base: "vesc1_current",
      method: "previous",
      tolerance_s: null,
    });
    const defaults: ViewSpec = {
      ...spec,
      align: { base: "vesc1_current", method: "previous", tolerance_s: null },
    };
    expect(fixTolerance(defaults, ctx).align).toEqual({
      base: "vesc1_current",
      method: "nearest",
      tolerance_s: null,
    });
    // without align settings: the default base (most records), nearest
    expect(fixTolerance(spec, ctx).align).toEqual({
      base: "vesc1_current",
      method: "nearest",
      tolerance_s: null,
    });
  });

  it("Match nearest picks the first topic without a default base", () => {
    // topics this session does not have: no default base
    const spec = withY("gone_a.data", "gone_b.data");
    expect(fixTolerance(spec, ctx).align).toEqual({
      base: "gone_a",
      method: "nearest",
      tolerance_s: null,
    });
  });
});
