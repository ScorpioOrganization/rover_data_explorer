import { describe, expect, it } from "vitest";
import type { Encoding } from "../../model/generated/Encoding";
import type { Interval } from "../../model/generated/Interval";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { arrowTable, f64, i64, utf8 } from "../../test/arrow";
import { at, testSchema } from "../../test/fixtures/schema";
import { enc } from "../../test/viewTypes";
import { optionToSvg } from "../common/echarts";
import { axisLabels } from "./axisLabels";
import { buildTimeSeriesOption, undrawnAxes } from "./buildOption";
import { formatNumber } from "./format";
import { seriesColor } from "./series";
import type { TimeSeriesStyle } from "./style";

const ctx = makeSchemaContext(testSchema);
const window: Interval = { t0_ns: at(100), t1_ns: at(200) };
const colors = {
  accent: "#cc6018",
  panel: "#444444",
  bg: "#2a2a2a",
  text: "#e6e6e6",
  border: "#5a5a5a",
  error: "#ff6b6b",
  warn: "#ffb84d",
  categorical: ["#c1", "#c2", "#c3", "#c4", "#c5", "#c6", "#c7", "#c8"],
};

interface Row {
  series: string;
  s: number;
  v: number | null;
  lo?: number | null;
  hi?: number | null;
}

function table(rows: Row[], meta: Record<string, string> = {}) {
  return arrowTable(
    {
      series: utf8(rows.map((r) => r.series)),
      t_ns: i64(rows.map((r) => at(r.s))),
      v: f64(rows.map((r) => r.v)),
      v_min: f64(rows.map((r) => (r.lo === undefined ? r.v : r.lo))),
      v_max: f64(rows.map((r) => (r.hi === undefined ? r.v : r.hi))),
    },
    {
      "rde.kind": "timeseries",
      "rde.downsampled": "false",
      "rde.bucket_ns": "0",
      "rde.rows_in_window": String(rows.length),
      "rde.rows_after_conditions": String(rows.length),
      "rde.unmatched_series": "[]",
      "rde.null_stamp_rows": "{}",
      ...meta,
    },
  );
}

function specOf(fields: string[], style: TimeSeriesStyle = {}, tooltip: string[] = []): ViewSpec {
  let spec = emptyViewSpec("timeseries");
  for (const f of fields) spec = addFieldToSpec(spec, f, "y");
  for (const f of tooltip) spec = addFieldToSpec(spec, f, "tooltip");
  return { ...spec, style: style as Record<string, unknown> };
}

type AnySeries = {
  id?: string;
  name?: string;
  type?: string;
  data?: unknown[];
  step?: unknown;
  stack?: string;
  yAxisIndex?: number;
  connectNulls?: boolean;
  markArea?: { data?: unknown[] };
  markLine?: { data?: unknown[] };
};

function build(
  t: ReturnType<typeof table>,
  spec: ViewSpec,
  extra: Partial<Parameters<typeof buildTimeSeriesOption>[0]> = {},
) {
  const option = buildTimeSeriesOption({
    table: t,
    spec,
    ctx,
    style: (spec.style ?? {}) as TimeSeriesStyle,
    highlight: null,
    keep: null,
    window,
    playheadNs: null,
    hoverNs: null,
    utc: true,
    mode: "clock",
    colors,
    ...extra,
  });
  const series = (option.series ?? []) as AnySeries[];
  return {
    option,
    series,
    lines: series.filter((s) => s.id?.startsWith("line:")),
    bands: series.filter((s) => s.id?.startsWith("band")),
    overlay: series.find((s) => s.id === "overlay"),
  };
}

describe("buildOption", () => {
  it("one line per series and no line for tooltip series", () => {
    const t = table([
      { series: "vesc1_current.data", s: 110, v: 1 },
      { series: "vesc1_current.data", s: 111, v: null },
      { series: "vesc1_current.data", s: 112, v: 2 },
      { series: "vesc1_temperature.data", s: 110.3, v: 30 },
      { series: "tooltip:robot_pose.pose.position.x", s: 110, v: 5 },
    ]);
    const spec = specOf(["vesc1_current.data", "vesc1_temperature.data"], {}, [
      "robot_pose.pose.position.x",
    ]);
    const { lines, bands } = build(t, spec);
    expect(lines.map((s) => s.name)).toEqual(["vesc1_current.data", "vesc1_temperature.data"]);
    expect(bands).toEqual([]);
    const current = lines[0];
    expect(current?.connectNulls).toBe(false);
    // a gap row (null value) stays a null so the line breaks
    expect(current?.data).toEqual([
      [at(110), 1],
      [at(111), null],
      [at(112), 2],
    ]);
  });

  it("band series uses v_min and v_max", () => {
    const t = table(
      [
        { series: "vesc1_current.data", s: 110, v: 1, lo: -2, hi: 40 },
        { series: "vesc1_current.data", s: 115, v: 3, lo: -2, hi: 40 },
        { series: "vesc1_current.data", s: 120, v: 2, lo: 0.5, hi: 7.5 },
      ],
      { "rde.downsampled": "true", "rde.bucket_ns": "10000000000" },
    );
    const spec = specOf(["vesc1_current.data"]);
    const { bands } = build(t, spec);
    expect(bands).toHaveLength(2);
    const [lower, upper] = bands;
    expect(lower?.stack).toBe(upper?.stack);
    expect(lower?.data).toEqual([
      [at(110), -2],
      [at(115), -2],
      [at(120), 0.5],
    ]);
    // the upper band is stacked on the lower: v_max - v_min
    expect(upper?.data).toEqual([
      [at(110), 42],
      [at(115), 42],
      [at(120), 7],
    ]);
    // the band toggles with its line in the legend: same name
    expect(lower?.name).toBe("vesc1_current.data");
    // the legend takes the first series of a name: the line, so its icon has the stroke
    const { series } = build(t, spec);
    expect(series.find((s) => s.name === "vesc1_current.data")?.id).toBe("line:vesc1_current.data");

    const off = build(t, specOf(["vesc1_current.data"], { showRange: false }));
    expect(off.bands).toEqual([]);
  });

  it("step lines for on change topics", () => {
    const t = table([
      { series: "autonomy_manager_state.state", s: 110, v: 1 },
      { series: "autonomy_manager_state.state", s: 150, v: 2 },
      { series: "vesc1_current.data", s: 110, v: 1 },
    ]);
    const { lines } = build(t, specOf(["autonomy_manager_state.state", "vesc1_current.data"]));
    expect(lines.find((s) => s.name === "autonomy_manager_state.state")?.step).toBe("end");
    expect(lines.find((s) => s.name === "vesc1_current.data")?.step).toBeFalsy();
  });

  it("second axis from style.axes", () => {
    const t = table([
      { series: "vesc1_current.data", s: 110, v: 1 },
      { series: "vesc1_temperature.data", s: 110, v: 30 },
    ]);
    const spec = specOf(["vesc1_current.data", "vesc1_temperature.data"], {
      axes: { "vesc1_temperature.data": 1 },
    });
    const { lines, option } = build(t, spec);
    expect(lines.find((s) => s.name === "vesc1_current.data")?.yAxisIndex).toBe(0);
    expect(lines.find((s) => s.name === "vesc1_temperature.data")?.yAxisIndex).toBe(1);
    const yAxes = option.yAxis as { name?: string; position?: string }[];
    expect(yAxes).toHaveLength(2);
    // the axis name defaults to the units of its fields
    expect(yAxes[0]?.name).toBe("A");
    expect(yAxes[1]?.name).toBe("°C");
    expect(yAxes[1]?.position).toBe("right");

    const labelled = build(
      t,
      specOf(["vesc1_current.data"], {
        yLabel: ["Current", null],
        yRange: [
          [0, 10],
          [null, null],
        ],
      }),
    );
    const left = (labelled.option.yAxis as { name?: string; min?: unknown; max?: unknown }[])[0];
    expect(left).toMatchObject({ name: "Current", min: 0, max: 10 });
  });

  it("an axis of counts has no unit and no state names", () => {
    const STATE = "autonomy_manager_state.state";
    type Axis = { name?: string; axisLabel?: { formatter?: (v: number) => string } };
    const axisOf = (field: string, aggregate: "count" | "max" | null, binned = true) => {
      const spec = addFieldToSpec(specOf([field]), "@time", "x");
      const e = spec.encodings;
      const x = { ...e.x!, bin: binned ? { time_ns: 60e9 } : null };
      const y = e.y.map((v) => ({ ...v, aggregate }));
      const t = table([{ series: field, s: 110, v: 1 }]);
      const o = build(t, { ...spec, encodings: { ...e, x, y } }).option;
      return (o.yAxis as Axis[])[0];
    };
    expect(axisOf("vesc1_current.data", "count")?.name).toBeUndefined();
    expect(axisOf("vesc1_current.data", "max")?.name).toBe("A");
    // without bins the server draws the samples whatever the aggregate
    expect(axisOf("vesc1_current.data", "count", false)?.name).toBe("A");
    expect(axisOf(STATE, "count")?.axisLabel?.formatter?.(1)).toBe("1");
    expect(axisOf(STATE, null)?.axisLabel?.formatter?.(1)).toBe("1");
    expect(axisOf(STATE, "max")?.axisLabel?.formatter?.(1)).not.toBe("1");
  });

  it("no empty left axis when every Y field is on the right", () => {
    const t = table([{ series: "vesc1_current.data", s: 110, v: 1 }]);
    const spec = specOf(["vesc1_current.data"], { axes: { "vesc1_current.data": 1 } });
    const yAxes = build(t, spec).option.yAxis as {
      show?: boolean;
      splitLine?: { show?: boolean };
    }[];
    expect(yAxes).toHaveLength(2);
    expect(yAxes[0]?.show).toBe(false);
    expect(yAxes[1]?.show).not.toBe(false);
    expect(yAxes[1]?.splitLine?.show).toBe(true);
  });

  describe("several axes", () => {
    const A = "vesc1_current.data"; // A
    const B = "vesc1_temperature.data"; // °C
    const C = "robot_pose.pose.position.x"; // m
    const D = "robot_pose.pose.position.y"; // m
    const ALL = [A, B, C, D];
    const four = table(
      ALL.flatMap((series, i) => [
        { series, s: 110, v: 10 ** i },
        { series, s: 120, v: 2 * 10 ** i },
      ]),
    );
    const axes = { [B]: 1, [C]: 2, [D]: 3 };
    type Axis = {
      show?: boolean;
      name?: string;
      position?: string;
      offset?: number;
      nameGap?: number;
      min?: number;
      nameTextStyle?: { color?: string };
      axisLabel?: { color?: string };
      splitLine?: { show?: boolean };
    };
    const axesOf = (o: ReturnType<typeof build>) => o.option.yAxis as Axis[];
    const gridOf = (o: ReturnType<typeof build>) =>
      o.option.grid as { left: number; right: number };

    it("axes of one side do not overlap and the plot keeps half of the width", () => {
      const wide = build(four, specOf(ALL, { axes }), { width: 1000 });
      const [left, right, left2, right2] = axesOf(wide);
      expect([left, right, left2, right2].map((x) => x?.position)).toEqual([
        "left",
        "right",
        "left",
        "right",
      ]);
      const { left: l, right: r } = gridOf(wide);
      for (const [inner, outer, margin] of [
        [left, left2, l],
        [right, right2, r],
      ] as [Axis, Axis, number][]) {
        // the outer axis starts beyond the name (12 px) of the inner one, its own name inside
        expect(outer.offset).toBeGreaterThanOrEqual((inner.nameGap ?? 0) + 12);
        expect(margin).toBeGreaterThanOrEqual((outer.offset ?? 0) + (outer.nameGap ?? 0) + 12);
      }
      expect(undrawnAxes(wide.option)).toBe(0);
      // the inner axes stay where a view with two axes has them
      const two = build(four, specOf([A, B], { axes: { [B]: 1 } }), { width: 1000 });
      expect(left2?.offset).toBe(gridOf(two).left);
      expect(right2?.offset).toBe(gridOf(two).right);

      for (const [width, undrawn] of [
        [400, 1],
        [280, 2],
        [160, 2],
      ] as const) {
        const narrow = build(four, specOf(ALL, { axes }), { width });
        expect(undrawnAxes(narrow.option), `${width}`).toBe(undrawn);
        expect(axesOf(narrow)[3]?.show).toBe(false);
        expect(narrow.lines).toHaveLength(4); // the lines stay, on their own scales
        expect(narrow.lines.map((x) => x.yAxisIndex)).toEqual([0, 1, 2, 3]);
        const g = gridOf(narrow);
        if (width >= 280) expect(width - g.left - g.right).toBeGreaterThanOrEqual(width / 2);
      }
    });

    it("an axis with one line takes the colour of the line", () => {
      const color = (o: ReturnType<typeof build>) =>
        axesOf(o).map((x) => [x.nameTextStyle?.color, x.axisLabel?.color]);
      expect(color(build(four, specOf(ALL, { axes: { [B]: 1 } })))).toEqual([
        [colors.text, colors.text],
        ["#c2", "#c2"],
      ]);
      expect(color(build(four, specOf([A, B, C], { axes: { [B]: 1, [C]: 2 } })))).toEqual([
        ["#c1", "#c1"],
        ["#c2", "#c2"],
        ["#c3", "#c3"],
      ]);
      // the only axis of a view stays plain
      expect(color(build(four, specOf([A])))).toEqual([[colors.text, colors.text]]);
      // a split field is several lines
      const split = table([
        { series: `${A}|0`, s: 110, v: 1 },
        { series: `${A}|1`, s: 110, v: 2 },
        { series: `${B}|0`, s: 110, v: 3 },
      ]);
      const spec = specOf([A, B], { axes: { [B]: 1 } });
      const bySplit = { ...spec, encodings: { ...spec.encodings, split: enc("x.y") } };
      expect(color(build(split, bySplit))[0]).toEqual([colors.text, colors.text]);
    });

    it("the range of one axis does not change the others", () => {
      const none: [null, null] = [null, null];
      const plain = build(four, specOf(ALL, { axes }));
      const set = build(four, specOf(ALL, { axes, yRange: [none, none, [0, null], none] }));
      expect(axesOf(set).map((x) => x.min)).toEqual([undefined, undefined, 0, undefined]);
      for (const i of [0, 1, 3]) {
        expect(JSON.stringify(axesOf(set)[i])).toBe(JSON.stringify(axesOf(plain)[i]));
      }
    });

    it("grid lines come from the first drawn axis only", () => {
      const grid = (style: TimeSeriesStyle) =>
        axesOf(build(four, specOf(ALL, style))).map((x) => x.splitLine?.show ?? false);
      expect(grid({ axes })).toEqual([true, false, false, false]);
      expect(grid({ axes: { [A]: 1, [B]: 1, [C]: 1, [D]: 3 } })).toEqual([
        false,
        true,
        false,
        false,
      ]);
    });

    it("grid lines stay when the lines of the first axis are switched off", () => {
      const o = build(four, specOf(ALL, { axes, hidden: [A] }));
      expect(axesOf(o).map((x) => x.splitLine?.show)).toEqual([false, true, false, false]);
      const none = build(four, specOf(ALL, { axes, hidden: ALL }));
      expect(axesOf(none).map((x) => x.splitLine?.show)).toEqual([true, false, false, false]);
    });

    it("the time axis stays at the bottom with several axes", () => {
      const onZero = (o: ReturnType<typeof build>) =>
        (o.option.xAxis as { axisLine: { onZero?: boolean } }).axisLine.onZero;
      expect(onZero(build(four, specOf([A, B], { axes: { [B]: 1 } })))).toBe(false);
      // with one axis it marks the zero of that axis, as before
      expect(onZero(build(four, specOf([A])))).toBeUndefined();
    });

    it("a field that has left Y is not drawn from the old result", () => {
      const o = build(four, specOf([A, B], { axes: { [B]: 1 } }));
      expect(o.lines.map((x) => x.name)).toEqual([A, B]);
    });

    it("an axis whose lines are switched off is not missed", () => {
      const o = build(four, specOf(ALL, { axes, hidden: [D] }), { width: 400 });
      expect(axesOf(o)[3]?.show).toBe(false);
      expect(undrawnAxes(o.option)).toBe(0);
    });

    it("a spec saved with two axes gives the same option as before", () => {
      const o = build(
        four,
        specOf([A, B], {
          axes: { [B]: 1 },
          yLabel: [null, "Temp"],
          yRange: [
            [0, 9],
            [null, 50],
          ],
        }),
      );
      expect(gridOf(o)).toMatchObject({ left: 64, right: 64 });
      expect(axesOf(o)).toMatchObject([
        { position: "left", name: "A", nameGap: 48, min: 0, max: 9 },
        { position: "right", name: "Temp", nameGap: 48, max: 50 },
      ]);
      expect(axesOf(o).map((x) => x.offset ?? 0)).toEqual([0, 0]);
    });
  });

  it("series colours follow the Y shelf, not the series of the result", () => {
    const spec = specOf(["vesc1_current.data", "vesc1_temperature.data"]);
    const colorOf = (rows: Row[], name: string) =>
      (build(table(rows), spec).lines.find((s) => s.name === name) as { color?: string })?.color;
    const both = [
      { series: "vesc1_current.data", s: 110, v: 1 },
      { series: "vesc1_temperature.data", s: 110, v: 30 },
    ];
    expect(colorOf(both, "vesc1_temperature.data")).toBe("#c2");
    // the first field has no rows in this window: the second keeps its colour
    expect(colorOf(both.slice(1), "vesc1_temperature.data")).toBe("#c2");

    // split series: the colour comes from the split value, so it stays when others come and go
    const split = specOf(["rover_can_driver_devices_status.data[].restart_counter"]);
    const name = (v: string) => `rover_can_driver_devices_status.data[].restart_counter|${v}`;
    const splitColor = (values: string[], v: string) =>
      (
        build(table(values.map((x) => ({ series: name(x), s: 110, v: 1 }))), split).lines.find(
          (s) => s.name === name(v),
        ) as { color?: string }
      )?.color;
    expect(splitColor(["2", "3"], "3")).toBe(splitColor(["3"], "3"));
    expect(splitColor(["2", "3"], "2")).not.toBe(splitColor(["2", "3"], "3"));
    expect(splitColor(["wheel_fl", "wheel_fr"], "wheel_fr")).toBe(
      splitColor(["wheel_fr"], "wheel_fr"),
    );
  });

  it("missing theme colours fall back to theme tokens", () => {
    const t = table([{ series: "vesc1_current.data", s: 110, v: 1 }]);
    const { lines } = build(t, specOf(["vesc1_current.data"]), {
      colors: { ...colors, categorical: ["", "", "", "", "", "", "", ""] },
    });
    expect((lines[0] as { color?: string }).color).toBe(colors.text);
  });

  it("hidden series are unselected in the legend", () => {
    const t = table([
      { series: "vesc1_current.data", s: 110, v: 1 },
      { series: "vesc1_temperature.data", s: 110, v: 30 },
    ]);
    const spec = specOf(["vesc1_current.data", "vesc1_temperature.data"], {
      hidden: ["vesc1_temperature.data"],
    });
    const legend = build(t, spec).option.legend as {
      data: string[];
      selected: Record<string, boolean>;
    };
    expect(legend.data).toEqual(["vesc1_current.data", "vesc1_temperature.data"]);
    expect(legend.selected).toEqual({
      "vesc1_current.data": true,
      "vesc1_temperature.data": false,
    });
  });

  it("names the __null__ split no value", () => {
    const t = table([
      { series: "vesc1_current.data|null", s: 110, v: 1 },
      { series: "vesc1_current.data|__null__", s: 110, v: 2 },
    ]);
    const legend = build(t, specOf(["vesc1_current.data"])).option.legend as {
      data: string[];
      formatter(name: string): string;
    };
    expect(legend.data.map((n) => legend.formatter(n))).toEqual([
      "vesc1_current.data | null",
      "vesc1_current.data | no value",
    ]);
  });

  it("a sample next to the window counts with the line's value at the window edge", () => {
    // A spike 10 s after the window end and a low sample 10 s before its start: the line is cut
    // at the edges, so they do not widen the Y axis.
    const t = table([
      { series: "vesc1_current.data", s: 90, v: -100 },
      { series: "vesc1_current.data", s: 110, v: 0 },
      { series: "vesc1_current.data", s: 190, v: 10 },
      { series: "vesc1_current.data", s: 210, v: 1010 },
    ]);
    const { lines } = build(t, specOf(["vesc1_current.data"]));
    expect(lines[0]?.data).toEqual([
      [at(100), -50],
      [at(110), 0],
      [at(190), 10],
      [at(200), 510],
    ]);
  });

  it("an on change value is held to the window edges", () => {
    const name = "autonomy_manager_state.state";
    const step = table([
      { series: name, s: 90, v: 1 },
      { series: name, s: 150, v: 2 },
      { series: name, s: 260, v: 7 },
    ]);
    expect(build(step, specOf([name])).lines[0]?.data).toEqual([
      [at(100), 1],
      [at(150), 2],
      [at(200), 2],
    ]);
    // no sample inside the window: the held value crosses it
    const across = table([
      { series: name, s: 90, v: 1 },
      { series: name, s: 260, v: 7 },
    ]);
    expect(build(across, specOf([name])).lines[0]?.data).toEqual([
      [at(100), 1],
      [at(200), 1],
    ]);
  });

  it("a line that breaks before the window edge is not continued to it", () => {
    const t = table([
      { series: "vesc1_current.data", s: 90, v: 5 },
      { series: "vesc1_current.data", s: 95, v: null },
      { series: "vesc1_current.data", s: 110, v: 1 },
      { series: "vesc1_current.data", s: 120, v: null },
      { series: "vesc1_current.data", s: 210, v: 9 },
    ]);
    expect(build(t, specOf(["vesc1_current.data"])).lines[0]?.data).toEqual([
      [at(110), 1],
      [at(120), null],
    ]);
  });

  it("highlight and excluded intervals become mark areas", () => {
    const t = table([{ series: "vesc1_current.data", s: 110, v: 1 }]);
    const { overlay } = build(t, specOf(["vesc1_current.data"]), {
      highlight: [{ t0_ns: at(120), t1_ns: at(130) }],
      keep: [
        { t0_ns: at(50), t1_ns: at(110) },
        { t0_ns: at(140), t1_ns: at(150) },
      ],
      playheadNs: at(160),
      hoverNs: at(170),
    });
    const areas = (overlay?.markArea?.data ?? []) as [{ xAxis: number }, { xAxis: number }][];
    const spans = areas.map(([a, b]) => [a.xAxis, b.xAxis]);
    expect(spans).toEqual([
      [at(120), at(130)], // highlight
      [at(110), at(140)], // excluded: the window minus keep
      [at(150), at(200)],
    ]);
    const lines = (overlay?.markLine?.data ?? []) as { xAxis: number }[];
    expect(lines.map((l) => l.xAxis)).toEqual([at(160), at(170)]);
  });
});

describe("margins from the axis labels", () => {
  const BIG = 123456789012345;
  const grid = (o: ReturnType<typeof build>) => o.option.grid as { left: number; right: number };
  const one = (v: number, style: TimeSeriesStyle = {}) =>
    build(
      table([
        { series: "vesc1_current.data", s: 110, v },
        { series: "vesc1_current.data", s: 120, v: v + 5 },
      ]),
      specOf(["vesc1_current.data"], style),
    );

  it("left margin fits a 90 px Y label", () => {
    // no canvas in this test: 6.5 px per character, so 15 digits are 97.5 px
    const wide = one(BIG);
    const axis = (wide.option.yAxis as { nameGap?: number }[])[0];
    expect(axis?.nameGap).toBeGreaterThanOrEqual(8 + 97.5);
    // the axis name (12 px) stands beside the labels, inside the view
    expect(grid(wide).left).toBeGreaterThanOrEqual((axis?.nameGap ?? 0) + 12);
    // short labels keep the usual margin, so stacked views line up
    expect(grid(one(1)).left).toBe(64);
  });

  it("fits the labels when a fixed end lies beyond the data", () => {
    // ECharts swaps the ends and labels from 1 to the data
    const none: [null, null] = [null, null];
    expect(grid(one(BIG, { yRange: [[null, 1], none] })).left).toBeGreaterThanOrEqual(8 + 97.5);
  });

  it("the right margin fits the labels of the second axis", () => {
    const right = one(BIG, { axes: { "vesc1_current.data": 1 } });
    expect(grid(right).right).toBeGreaterThanOrEqual(8 + 97.5 + 12);
  });

  it("has no left margin for labels when every Y is on the right", () => {
    expect(grid(one(1, { axes: { "vesc1_current.data": 1 } })).left).toBe(24);
  });

  it("measures the labels ECharts draws", async () => {
    for (const [lo, hi] of [
      [0.1, 0.7],
      [-1234.5, 88.25],
      [1e-7, 3e-7],
      [5, 5],
      [0, 0],
      [-3, -3],
      [99990, 100010],
    ] as [number, number][]) {
      const { option } = build(
        table([
          { series: "vesc1_current.data", s: 110, v: lo },
          { series: "vesc1_current.data", s: 120, v: hi },
        ]),
        specOf(["vesc1_current.data"]),
      );
      const svg = await optionToSvg(option, 800, 400).text();
      const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
      // the Y labels end at the axis (text-anchor end)
      const drawn = [...doc.querySelectorAll('text[text-anchor="end"]')].map(
        (e) => e.textContent ?? "",
      );
      expect(drawn.length).toBeGreaterThan(1);
      const longest = Math.max(...drawn.map((s) => s.length));
      const planned = axisLabels(lo, hi).map(formatNumber);
      expect(Math.max(...planned.map((s) => s.length))).toBeGreaterThanOrEqual(longest);
    }
  });
});

describe("series colours", () => {
  it("two Y fields with split values get distinct colours", () => {
    const rows = ["vesc1_current.data", "vesc1_temperature.data"].flatMap((f) =>
      ["0", "1", "2", "3"].map((v) => ({ series: `${f}|${v}`, s: 110, v: 1 })),
    );
    const { lines } = build(table(rows), specOf(["vesc1_current.data", "vesc1_temperature.data"]));
    const used = lines.map((s) => (s as { color?: string }).color);
    expect(used).toHaveLength(8);
    expect(new Set(used).size).toBe(8);
  });

  it.each([1, 2, 3, 4, 8])("a field split in 8 uses the whole palette, with %i Y fields", (n) => {
    const colors = { text: "#fff", categorical: ["a", "b", "c", "d", "e", "f", "g", "h"] };
    const fields = Array.from({ length: n }, (_, i) => `t${i}.data`);
    for (const field of fields) {
      const used = ["0", "1", "2", "3", "4", "5", "6", "7"].map((split) =>
        seriesColor({ field, split }, specOf(fields), colors),
      );
      expect(new Set(used).size).toBe(8);
    }
  });
});

describe("time format", () => {
  const timeEnc = (time_format: Encoding["time_format"]): Encoding => ({
    field: "@time",
    aggregate: null,
    bin: null,
    time_format,
    use_stamp: false,
  });
  type Axis = {
    axisLabel: { formatter(v: number): string };
    axisPointer: { label: { formatter(p: { value: unknown }): string } };
  };
  function texts(x: Encoding | null, mode: "clock" | "since_start") {
    const spec = specOf(["vesc1_current.data"]);
    const { option } = build(
      table([]),
      { ...spec, encodings: { ...spec.encodings, x } },
      {
        mode,
      },
    );
    const axis = option.xAxis as Axis;
    return [axis.axisLabel.formatter(at(83)), axis.axisPointer.label.formatter({ value: at(83) })];
  }

  it("Time without time_format follows the mode", () => {
    expect(texts(null, "since_start")).toEqual(["T+00:01:23", "T+00:01:23"]);
    expect(texts(timeEnc(null), "since_start")).toEqual(["T+00:01:23", "T+00:01:23"]);
    expect(texts(timeEnc(null), "clock")).toEqual(["22:14:43", "22:14:43.000"]);
  });

  it("an explicit time_format wins over the mode", () => {
    expect(texts(timeEnc("clock"), "since_start")).toEqual(["22:14:43", "22:14:43.000"]);
    expect(texts(timeEnc("seconds_since_start"), "since_start")).toEqual(["83.0 s", "83.0 s"]);
    expect(texts(timeEnc("since_start"), "clock")).toEqual(["T+00:01:23", "T+00:01:23"]);
  });
});
