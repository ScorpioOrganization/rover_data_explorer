import { beforeEach, describe, expect, it } from "vitest";
import { useSessionStore } from "../app/stores/sessionStore";
import type { Encodings } from "../model/generated/Encodings";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { makeSchemaContext } from "../model/schemaContext";
import { enc, specOf } from "../test/viewTypes";
import { TEST_SCHEMA } from "./common2d/testSchema";
import { eventsType } from "./events";
import { barMark, heatmapMark, histogramMark, pathMark, scatterMark, summaryMark } from "./marks2d";
import { getViewType, markOf, registerView } from "./registry";
import { tableType } from "./table";
import { timeSeriesType } from "./timeseries";
import type { MarkDef } from "./types";

const ctx = makeSchemaContext(TEST_SCHEMA);
const POSE_X = "robot_pose.pose.position.x";
const POSE_Y = "robot_pose.pose.position.y";
const YAW = "robot_pose.pose.orientation.yaw";
const PING = "ping_2_4_ghz.data";
const CURRENT = "vesc1_current.data";
const STATE = "autonomy_manager_state.state";
const ENABLED = "is_path_follower_enabled.data";
const IP = "routerboard_base_link_2_4ghz.ip_address";

await import("./map2d/register");
await import("./scatter/register");
await import("./bar/register");
await import("./histogram/register");
await import("./summary/register");
registerView(timeSeriesType);
registerView(tableType);
registerView(eventsType);

const line = timeSeriesType.marks[0] as MarkDef;
const ALL = { line, scatterMark, heatmapMark, pathMark, barMark, histogramMark, summaryMark };

/** The names of the marks that accept `e`. */
function enabled(e: Partial<Encodings>): string[] {
  const { encodings } = specOf("timeseries", e);
  return Object.values(ALL)
    .filter((m) => m.accepts(encodings, ctx))
    .map((m) => m.id);
}

const positions = { x: enc(POSE_X), y: [enc(POSE_Y)] };
const nearest = (base: string) => ({ base, method: "nearest", tolerance_s: null });
const bins = (s: ViewSpec) => [s.encodings.x?.bin, s.encodings.y[0]?.bin];

beforeEach(() => useSessionStore.setState({ ctx }));

describe("Show me", () => {
  it("positions enable path, scatter and heatmap with numeric color", () => {
    const marks = enabled({ ...positions, color: enc(PING) });
    expect(marks).toEqual(["scatter", "heatmap", "path", "bar"]);
    expect(enabled({ ...positions, color: enc(ENABLED) })).toContain("heatmap");
  });

  it("positions without color do not enable heatmap", () => {
    expect(enabled(positions)).toEqual(["scatter", "path", "bar"]);
    // the mean of state codes or of the time says nothing
    expect(enabled({ ...positions, color: enc(STATE) })).not.toContain("heatmap");
    expect(enabled({ ...positions, color: enc("@time") })).not.toContain("heatmap");
  });

  it("positions of two topics, or in the wrong order, are no path", () => {
    const goal = enc("path_planner_set_goal.position.y");
    expect(enabled({ x: enc(POSE_X), y: [goal], color: enc(PING) })).toEqual(["scatter", "bar"]);
    expect(enabled({ x: enc(POSE_Y), y: [enc(POSE_X)] })).not.toContain("path");
    expect(enabled({ x: enc(POSE_X), y: [enc(POSE_Y), enc(YAW)] })).toEqual(["bar"]);
  });

  it("Time and a number enable line, scatter and bar", () => {
    expect(enabled({ x: enc("@time"), y: [enc(CURRENT)] })).toEqual(["line", "scatter", "bar"]);
  });

  it("Time, a number and numeric color enable heatmap", () => {
    const e = { x: enc("@time"), y: [enc(CURRENT)], color: enc(PING) };
    expect(enabled(e)).toEqual(["line", "scatter", "heatmap", "bar"]);
    expect(enabled({ ...e, x: enc(CURRENT), y: [enc("@time")] })).toContain("heatmap");
    // a text has no place on an axis, and Time over Time no cells
    expect(enabled({ ...e, y: [enc(IP)] })).toEqual([]);
    expect(enabled({ ...e, y: [enc("@time")] })).not.toContain("heatmap");
  });

  it("an enum alone enables histogram and bar", () => {
    expect(enabled({ x: enc(STATE) })).toEqual(["bar", "histogram"]);
  });

  it("fields on Y only enable summary", () => {
    // a time series needs no X, so Line fits as well
    expect(enabled({ y: [enc(CURRENT), enc(STATE)] })).toEqual(["line", "summary"]);
    expect(enabled({ y: [enc(CURRENT)], split: enc(STATE) })).toEqual(["line"]);
  });

  it("heatmap on positions becomes map2d with 2 m cells aligned on the color topic", () => {
    const from = specOf("scatter", {
      ...positions,
      color: enc(PING),
      size: enc(CURRENT),
      split: enc(STATE),
    });
    const s = heatmapMark.apply({ ...from, title: "Ping", style: { point_size: 3 } }, ctx);
    expect(s).toMatchObject({ id: from.id, title: "Ping", kind: "map2d", style: {} });
    expect(bins(s)).toEqual([{ width: 2 }, { width: 2 }]);
    expect(s.encodings.color).toEqual({ ...enc(PING), aggregate: "mean" });
    expect(s.align).toEqual(nearest("ping_2_4_ghz"));
    // a map has no Size and no Split
    expect(s.encodings.size).toBeNull();
    expect(s.encodings.split).toBeNull();
  });

  it("heatmap of a field of the pose topic has align null", () => {
    const from = specOf("map2d", { ...positions, color: enc(YAW) });
    const s = heatmapMark.apply({ ...from, align: null }, ctx);
    expect(s.align).toBeNull();
  });

  it("heatmap with Time becomes a binned scatter with 1 min bins", () => {
    const from = specOf("timeseries", {
      x: enc("@time"),
      y: [enc(CURRENT)],
      color: enc(PING),
    });
    const s = heatmapMark.apply(from, ctx);
    expect(s.kind).toBe("scatter");
    expect(bins(s)).toEqual([{ time_ns: 60e9 }, null]);
    expect(s.encodings.color?.aggregate).toBe("mean");
    const turned = heatmapMark.apply(
      specOf("scatter", { x: enc(CURRENT), y: [enc("@time")], color: enc(PING) }),
      ctx,
    );
    expect(bins(turned)).toEqual([null, { time_ns: 60e9 }]);
  });

  it("heatmap of two plain numbers takes a 20th of the range of X as its bins", () => {
    // probe.x is 1 to 3
    const from = specOf("scatter", { x: enc("probe.x"), y: [enc("probe.y")] });
    const s = heatmapMark.apply(from, ctx);
    expect(s.kind).toBe("scatter");
    expect(bins(s)).toEqual([{ width: 0.1 }, null]);
    expect(markOf(s)).toBe("heatmap");
    // without a known range on X, the one of Y; without any, it stays a scatter
    const onY = specOf("scatter", { x: enc(STATE), y: [enc("probe.y")] });
    expect(bins(heatmapMark.apply(onY, ctx))).toEqual([null, { width: 0.1 }]);
    const none = specOf("scatter", { x: enc(STATE), y: [enc(ENABLED)] });
    expect(bins(heatmapMark.apply(none, ctx))).toEqual([null, null]);
  });

  it("a map of plain numbers stays a map as heatmap", () => {
    const from = specOf("map2d", { x: enc("probe.x"), y: [enc("probe.y")], color: enc("probe.v") });
    const s = heatmapMark.apply(from, ctx);
    expect(s.kind).toBe("map2d");
    expect(markOf(s)).toBe("heatmap");
  });

  it("path on robot_pose alone has align null", () => {
    const s = pathMark.apply(specOf("scatter", positions), ctx);
    expect(s).toMatchObject({ kind: "map2d", align: null });
    const timed = pathMark.apply(specOf("scatter", { ...positions, color: enc("@time") }), ctx);
    expect(timed.align).toBeNull();
    expect(timed.encodings.color?.field).toBe("@time");
  });

  it("path coloured by another topic aligns on the pose and has no bins", () => {
    const heat = heatmapMark.apply(specOf("map2d", { ...positions, color: enc(PING) }), ctx);
    const s = pathMark.apply({ ...heat, style: { robot: false } }, ctx);
    expect(bins(s)).toEqual([null, null]);
    expect(s.encodings.color?.aggregate).toBeNull();
    expect(s.align).toEqual(nearest("robot_pose"));
    // the style of the same kind stays
    expect(s.style).toEqual({ robot: false });
  });

  it("heatmap of ping on robot_pose aligns on ping_2_4_ghz", () => {
    const path = pathMark.apply(specOf("map2d", { ...positions, color: enc(PING) }), ctx);
    expect(heatmapMark.apply(path, ctx).align).toEqual(nearest("ping_2_4_ghz"));
  });

  it("path and heatmap keep a chosen method and tolerance and change the base", () => {
    const align = { base: "robot_pose", method: "linear" as const, tolerance_s: 2 };
    const path = { ...specOf("map2d", { ...positions, color: enc(PING) }), align };
    const heat = heatmapMark.apply(path, ctx);
    expect(heat.align).toEqual({ ...align, base: "ping_2_4_ghz" });
    expect(pathMark.apply(heat, ctx).align).toEqual(align);
  });

  it("scatter drops the bins and what a scatter cannot draw", () => {
    const from = specOf("bar", {
      x: { ...enc("@time"), bin: { time_ns: 60e9 } },
      y: [enc(IP), { ...enc(CURRENT), aggregate: "mean" }, enc(PING)],
      split: enc(STATE),
    });
    const s = scatterMark.apply(from, ctx);
    expect(s.kind).toBe("scatter");
    expect(bins(s)).toEqual([null, null]);
    expect(s.encodings.y).toEqual([enc(CURRENT)]);
    expect(s.encodings.split).toEqual(enc(STATE));
  });

  it("bar bins Time by the minute and takes the mean of numbers", () => {
    const from = specOf("timeseries", {
      x: enc("@time"),
      y: [enc(CURRENT), { ...enc(PING), aggregate: "max" }, enc(IP)],
      color: enc(PING),
    });
    const s = barMark.apply(from, ctx);
    expect(s.kind).toBe("bar");
    expect(s.encodings.x?.bin).toEqual({ time_ns: 60e9 });
    expect(s.encodings.y.map((y) => [y.field, y.aggregate])).toEqual([
      [CURRENT, "mean"],
      [PING, "max"],
    ]);
    expect(s.encodings.color).toBeNull();
    // bins of Time that are there stay
    const ten = { ...enc("@time"), bin: { time_ns: 600e9 } };
    expect(barMark.apply(specOf("bar", { x: ten }), ctx).encodings.x).toEqual(ten);
  });

  it("histogram and summary keep the fields they draw", () => {
    const h = histogramMark.apply(specOf("bar", { x: enc(STATE), split: enc(STATE) }), ctx);
    expect(h).toEqual({ ...specOf("histogram", { x: enc(STATE) }), id: h.id });
    const time = histogramMark.apply(specOf("bar", { x: enc("@time") }), ctx);
    expect(time.encodings.x).toBeNull();
    const s = summaryMark.apply(
      specOf("timeseries", { x: enc("@time"), y: [enc(CURRENT), enc(STATE)], split: enc(STATE) }),
      ctx,
    );
    expect(s.encodings).toEqual(specOf("summary", { y: [enc(CURRENT), enc(STATE)] }).encodings);
  });

  it("Line shows samples again after Bar or Heatmap", () => {
    const from = specOf("timeseries", {
      x: enc("@time"),
      y: [enc(CURRENT)],
      color: enc(PING),
      tooltip: [enc(PING)],
    });
    for (const mark of [barMark, heatmapMark]) {
      const s = line.apply(mark.apply(from, ctx), ctx);
      expect(s.kind).toBe("timeseries");
      expect(s.encodings.x).toEqual(enc("@time"));
      expect(s.encodings.y).toEqual([enc(CURRENT)]);
      expect(s.encodings.tooltip).toEqual([enc(PING)]);
    }
    const max = { ...enc(PING), aggregate: "max" as const, bin: { width: 2 } };
    const bar = specOf("bar", { y: [max], tooltip: [max] });
    const s = line.apply(bar, ctx);
    expect([s.encodings.y, s.encodings.tooltip]).toEqual([[enc(PING)], [enc(PING)]]);
    // the bins and aggregates of a time series itself stay
    const x = { ...enc("@time"), bin: { time_ns: 60e9 } };
    const binned = specOf("timeseries", { x, y: [{ ...enc(CURRENT), aggregate: "max" }] });
    expect(line.apply(binned, ctx).encodings).toEqual(binned.encodings);
  });

  it("Summary after Bar shows every figure, not the mean of the bars", () => {
    const from = specOf("timeseries", { x: enc("@time"), y: [enc(CURRENT)] });
    const s = summaryMark.apply(barMark.apply(from, ctx), ctx);
    expect(s.encodings.y).toEqual([enc(CURRENT)]);
    // an aggregate of a summary itself stays
    const own = specOf("summary", { y: [{ ...enc(CURRENT), aggregate: "max" }] });
    expect(summaryMark.apply(own, ctx).encodings).toEqual(own.encodings);
  });

  it("markOf reads the mark back from kind and bins", () => {
    const from = specOf("timeseries", { ...positions, color: enc(PING) });
    expect(markOf(heatmapMark.apply(from, ctx))).toBe("heatmap");
    expect(markOf(pathMark.apply(from, ctx))).toBe("path");
    expect(markOf(scatterMark.apply(from, ctx))).toBe("scatter");
    const timed = specOf("timeseries", { x: enc("@time"), y: [enc(CURRENT)], color: enc(PING) });
    expect(markOf(heatmapMark.apply(timed, ctx))).toBe("heatmap");
    expect(markOf(barMark.apply(timed, ctx))).toBe("bar");
    // Time without a bin (added through the shelf): still a bar
    expect(markOf(specOf("bar", { x: enc("@time") }))).toBe("bar");
    expect(markOf(specOf("histogram", { x: enc(STATE) }))).toBe("histogram");
    expect(markOf(specOf("summary", { y: [enc(STATE)] }))).toBe("summary");
    // a scatter of positions with bins is not the map its mark makes
    const cells = { x: { ...enc(POSE_X), bin: { width: 5 } }, y: [enc(POSE_Y)] };
    expect(markOf(specOf("scatter", cells))).toBe("heatmap");
  });

  it("a scatter binned on two plain numbers reads as heatmap", () => {
    const bin = { width: 2 };
    const s = specOf("scatter", {
      x: { ...enc("probe.x"), bin },
      y: [{ ...enc("probe.y"), bin }],
    });
    expect(markOf(s)).toBe("heatmap");
    expect(heatmapMark.apply(s, ctx).encodings).toEqual(s.encodings);
  });

  it("markOf keeps the M2 answers", () => {
    const y = [enc(CURRENT)];
    expect(markOf(specOf("timeseries", { y }))).toBe("line");
    const binned = { ...enc("@time"), bin: { time_ns: 60e9 } };
    expect(markOf(specOf("timeseries", { x: binned, y }))).toBe("line");
    expect(markOf({ ...specOf("timeseries", { y }), style: { mode: "area" } })).toBe("line");
    expect(markOf(specOf("table", { y }))).toBe("table");
    expect(markOf(specOf("events", { y: [enc(STATE)] }))).toBe("events");
    expect(getViewType("timeseries")).toBe(timeSeriesType);
  });
});
