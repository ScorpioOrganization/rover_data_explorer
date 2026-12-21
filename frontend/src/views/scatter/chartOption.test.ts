import { describe, expect, it } from "vitest";
import i18n from "../../i18n";
import type { ShelfId } from "../../model/viewSpec";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { at } from "../../test/fixtures/schema";
import { TEST_SCHEMA, VIRIDIS, makeTable } from "../common2d";
import { scatterOption } from "./chartOption";

const ctx = makeSchemaContext(TEST_SCHEMA);
const PING = "ping_2_4_ghz.data";
const CURRENT = "vesc1_current.data";
const STATE = "autonomy_manager_state.state";
const ns = (s: number) => BigInt(at(s));
const utc = { utc: true, mode: "since_start" as const };

function specOf(fields: Partial<Record<ShelfId, string>>): ViewSpec {
  return Object.entries(fields).reduce(
    (s, [shelf, field]) => addFieldToSpec(s, field, shelf as ShelfId),
    emptyViewSpec("scatter"),
  );
}

interface Row {
  x?: number;
  y?: number;
  color?: number | null;
  size?: number | null;
  split?: string | null;
}
const points = (rows: Row[]) =>
  makeTable({
    x: rows.map((r, i) => r.x ?? i),
    y: rows.map((r) => r.y ?? 0),
    color: rows.map((r) => r.color ?? null),
    size: rows.map((r) => r.size ?? null),
    split: rows.map((r) => r.split ?? null),
    t_ns: rows.map((_, i) => ns(i)),
    segment: rows.map(() => 0),
  });

/** The parts of an option the tests read. */
interface Opt {
  useUTC?: boolean;
  xAxis: Axis;
  yAxis: Axis;
  legend: { show: boolean; data: string[]; selected?: Record<string, boolean> };
  visualMap?: { min: number; max: number; seriesIndex: number[]; inRange: { color: string[] } };
  series: {
    name?: string;
    type: string;
    data: (number | null)[][];
    symbol?: string;
    symbolSize?: number | ((v: (number | null)[]) => number);
    itemStyle: { color: string };
  }[];
  tooltip: { formatter(p: unknown): HTMLElement | string };
}
interface Axis {
  type: string;
  min?: (v: { min: number; max: number }) => number;
  max?: (v: { min: number; max: number }) => number;
  minInterval?: number;
  scale?: boolean;
  name: string;
  axisLabel: { formatter(v: number): string };
}
const option = (...a: Parameters<typeof scatterOption>) => scatterOption(...a) as unknown as Opt;
// the fixture starts at 22:13:20 UTC
const label83 = (spec: ViewSpec, time: Parameters<typeof scatterOption>[4]) => {
  const o = option(points([{ x: at(83) }]), spec, ctx, i18n.t, time);
  return o.xAxis.axisLabel.formatter(at(83) / 1e6);
};

describe("scatterOption", () => {
  const timed = specOf({ x: "@time", y: CURRENT });
  const withFormat = (time_format: "clock" | "since_start" | null): ViewSpec => ({
    ...timed,
    encodings: { ...timed.encodings, x: { ...timed.encodings.x!, time_format } },
  });

  it("uses a time axis for Time on X formatted since start", () => {
    const o = option(points([{ x: at(83), y: 10 }]), withFormat("since_start"), ctx, i18n.t, {
      utc: true,
      mode: "clock",
    });
    expect(o.xAxis.type).toBe("time");
    expect(o.useUTC).toBe(true);
    expect(o.series[0]?.data[0]?.[0]).toBe(at(83) / 1e6);
    expect(o.xAxis.axisLabel.formatter(at(83) / 1e6)).toBe("T+00:01:23");
  });

  it("follows the timeline mode without a time_format", () => {
    expect(label83(withFormat(null), { utc: true, mode: "clock" })).toBe("22:14:43");
    expect(label83(withFormat(null), utc)).toBe("T+00:01:23");
  });

  it("keeps an explicit time_format whatever the mode", () => {
    expect(label83(withFormat("clock"), utc)).toBe("22:14:43");
  });

  it("names the axes with the unit and does not force zero onto them", () => {
    const o = option(points([{}]), specOf({ x: PING, y: CURRENT }), ctx, i18n.t, utc);
    expect([o.xAxis.name, o.yAxis.name]).toEqual([`${PING} (ms)`, `${CURRENT} (A)`]);
    expect(o.xAxis).toMatchObject({ type: "value", scale: true });
    const errors = option(
      points([{}]),
      specOf({ x: "errors_counter.data", y: PING }),
      ctx,
      i18n.t,
      utc,
    );
    expect(errors.xAxis.name).toBe("Errors");
  });

  it("shows the states of an enum axis by name", () => {
    const o = option(points([{ y: 4 }]), specOf({ x: "@time", y: STATE }), ctx, i18n.t, utc);
    expect(o.yAxis.minInterval).toBe(1);
    const label = o.yAxis.axisLabel.formatter;
    expect([label(4), label(0), label(0.5), label(17)]).toEqual(["FINISH", "IDLE", "", "17"]);
    expect([o.yAxis.min?.({ min: 1, max: 4 }), o.yAxis.max?.({ min: 1, max: 4 })]).toEqual([
      0.5, 4.5,
    ]);
  });

  it("makes one series per split value with categorical colours", () => {
    const root = document.documentElement.style;
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8]) root.setProperty(`--rde-c${i}`, `#00000${i}`);
    const rows = [{ split: "b" }, { split: "a", x: 5 }, { split: "b", x: 7 }];
    const o = option(points(rows), specOf({ x: PING, y: CURRENT, split: STATE }), ctx, i18n.t, utc);
    root.cssText = "";
    expect(o.series.map((s) => [s.name, s.itemStyle.color, s.data.map((d) => d[0])])).toEqual([
      ["a", "#000001", [5]],
      ["b", "#000002", [0, 7]],
    ]);
    expect(o.legend).toMatchObject({ show: true, data: ["a", "b"] });
  });

  it("leaves out a point that is no number", () => {
    const o = option(
      points([{ x: NaN }, { x: 1 }]),
      specOf({ x: PING, y: CURRENT }),
      ctx,
      i18n.t,
      utc,
    );
    expect(o.series[0]?.data.map((d) => d[0])).toEqual([1]);
  });

  it("maps Size to 4..16 px", () => {
    const rows = [{ size: 10 }, { size: 20 }, { size: 15 }, { size: null }];
    const spec = specOf({ x: PING, y: CURRENT, size: CURRENT });
    const [s] = option(points(rows), spec, ctx, i18n.t, utc).series;
    const size = s?.symbolSize as (v: (number | null)[]) => number;
    expect(s?.data.map(size)).toEqual([4, 16, 10, 4]);
  });

  it("draws points of one size without a Size field, 6 px unless the style says so", () => {
    const spec = specOf({ x: PING, y: CURRENT });
    const size = (s: ViewSpec) => option(points([{}]), s, ctx, i18n.t, utc).series[0]?.symbolSize;
    expect(size(spec)).toBe(6);
    expect(size({ ...spec, style: { point_size: 9 } })).toBe(9);
  });

  it("colours by a number on the viridis scale, points without a value apart", () => {
    const spec = specOf({ x: PING, y: CURRENT, color: PING });
    const rows = [{ color: 5 }, { color: 50 }, { color: null }];
    const o = option(points(rows), spec, ctx, i18n.t, utc);
    expect(o.visualMap).toMatchObject({ min: 5, max: 50, inRange: { color: VIRIDIS } });
    expect(o.series.map((s) => s.data.length)).toEqual([2, 1]);
    expect(o.visualMap?.seriesIndex).toEqual([0]);
  });

  it("with Color and Split the symbol tells the split values apart", () => {
    const spec = specOf({ x: PING, y: CURRENT, color: PING, split: STATE });
    const rows = [
      { color: 5, split: "a" },
      { color: 50, split: "b" },
    ];
    const o = option(points(rows), spec, ctx, i18n.t, utc);
    expect(new Set(o.series.map((s) => s.symbol)).size).toBe(2);
    expect(o.visualMap?.seriesIndex).toEqual([0, 1]);
  });

  it("the tooltip reads the row of the result, also in a split series", () => {
    const spec = specOf({ x: PING, y: CURRENT, split: STATE });
    const rows = [
      { split: "a", y: 10 },
      { split: "b", y: 20 },
    ];
    const o = option(points(rows), spec, ctx, i18n.t, utc);
    const s = o.series[1];
    const el = o.tooltip.formatter({ seriesName: s?.name, value: s?.data[0] }) as HTMLElement;
    expect([...el.children].map((c) => c.textContent)).toEqual([
      "b",
      "T+00:00:01",
      `${PING}: 1 ms`,
      `${CURRENT}: 20 A`,
    ]);
  });

  it("renders cells instead of points for a binned spec", () => {
    const cells = makeTable({
      x0: [at(0), at(60)],
      x1: [at(60), at(120)],
      y0: [1, 4],
      y1: [1, 4],
      value: [10, 20],
      count: [60, 30],
      split: [null, null],
      label: [null, null],
    });
    const spec = specOf({ x: "@time", y: STATE, color: CURRENT });
    const o = option(cells, spec, ctx, i18n.t, utc);
    expect(o.series).toHaveLength(1);
    expect(o.series[0]?.type).toBe("custom");
    // Time in ms; a state, which has no width in the result, gets the space of one
    expect(o.series[0]?.data).toEqual([
      [at(0) / 1e6, at(60) / 1e6, 0.5, 1.5, 10, 0],
      [at(60) / 1e6, at(120) / 1e6, 3.5, 4.5, 20, 1],
    ]);
    // no state more than the cells have
    expect([o.yAxis.min?.({ min: 0.5, max: 4.5 }), o.yAxis.max?.({ min: 0.5, max: 4.5 })]).toEqual([
      0.5, 4.5,
    ]);
    expect(o.visualMap).toMatchObject({ min: 10, max: 20 });
    const el = o.tooltip.formatter({ value: o.series[0]?.data[1] }) as HTMLElement;
    expect(el.textContent).toContain("20 A");
    expect(el.textContent).toContain("Time: T+00:01:00 to T+00:02:00");
  });

  it("shows the Other split as translated text", () => {
    const rows = [{ split: "__other__" }, { split: "z" }, { split: null }];
    const spec = specOf({ x: PING, y: CURRENT, split: STATE });
    const o = option(points(rows), spec, ctx, i18n.t, utc);
    expect(o.series.map((s) => s.name)).toEqual(["z", "Other", "No value"]);
  });

  it("hides the split values of the style", () => {
    const rows = [{ split: "a" }, { split: "b" }];
    const spec = {
      ...specOf({ x: PING, y: CURRENT, split: STATE }),
      style: { hidden: ["b", "z"] },
    };
    const o = option(points(rows), spec, ctx, i18n.t, utc);
    expect(o.legend.selected).toEqual({ a: true, b: false });
  });

  it("the split values beyond the 15 with most points are one series, Other", () => {
    // 20 values; 1 to 4 have one point, the others two
    const rows = Array.from({ length: 40 }, (_, i) => ({ split: String((i % 20) + 1), y: i }))
      .filter((r, i) => i < 20 || Number(r.split) > 4)
      .concat([{ split: null as unknown as string, y: 99 }]);
    const spec = specOf({ x: PING, y: CURRENT, split: STATE });
    const o = option(points(rows), spec, ctx, i18n.t, utc);
    // of 16 values with two points the last by name, 9, is left out
    const kept = Array.from({ length: 16 }, (_, i) => String(i + 5)).filter((v) => v !== "9");
    expect(o.series.map((s) => s.name)).toEqual([...kept, "Other", "No value"]);
    const other = o.series[15];
    expect(other?.data).toHaveLength(6);
    // a point of Other says its own value
    const el = o.tooltip.formatter({
      seriesName: other?.name,
      value: other?.data[0],
    }) as HTMLElement;
    expect(el.children[0]?.textContent).toBe("1");
  });
});
