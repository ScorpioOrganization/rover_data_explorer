// The ECharts option of a time series view (decision 0013): every series at its own topic's
// times, a min/max band when downsampled, condition bands, playhead and linked hover lines.
import type { Table } from "apache-arrow";
import type { LineSeriesOption } from "echarts/charts";
import type { EChartsOption } from "../common/echarts";
import type { themeColors } from "../../app/ui/themeColors";
import { parseResultMeta } from "../../data/resultMeta";
import type { Interval } from "../../model/generated/Interval";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { effectiveTimeFormat, formatTime, type TimeMode } from "../../model/time";
import {
  cutToWindow,
  drawnSeries,
  isOnChange,
  orNull,
  seriesColor,
  seriesLabel,
  seriesOf,
  type Series,
} from "./series";
import { selectedNames } from "../common/legend";
import { textWidth } from "../common/textWidth";
import { axisLabels } from "./axisLabels";
import { MAX_Y_AXES, axisLabel, axisOf, axisRange, showRange, type TimeSeriesStyle } from "./style";
import { formatNumber, isPlainSeries } from "./format";

/**
 * Margins of the plot area in CSS pixels; `rightAxis` replaces `right` with a Y axis on the right. The
 * sides with a Y axis are at least this wide and grow with its labels (axisSpace), so views with
 * short labels line up. The plot area is exactly the view minus the margins of the option
 * (outerBoundsMode "none"), so the renderer maps mouse positions to times without asking the chart.
 */
export const GRID = { left: 64, right: 24, rightAxis: 64, top: 32, bottom: 28 };

/** Font size of the axis labels and names (ECharts' default). */
const AXIS_FONT_PX = 12;
/** Gap between an axis and its labels (ECharts' default). */
const AXIS_LABEL_GAP_PX = 8;
/** Distance of the axis name from the axis, for labels up to 36 px. */
const NAME_GAP_PX = 48;
/** Widest axis labels drawn whole, in pixels and as a share of the view; longer ones are cut. */
const MAX_LABEL_PX = 160;
const MAX_LABEL_SHARE = 0.3;
/** Share of the view the plot keeps: outer axes that would take more are not drawn. */
const MIN_PLOT_SHARE = 0.5;
/** The margins grow in steps, so small changes of the labels do not move the plot. */
const MARGIN_STEP_PX = 8;

/** Opacity of the min/max band, the highlight bands and the excluded bands. */
const BAND_OPACITY = 0.18;
const HIGHLIGHT_OPACITY = 0.15;
const EXCLUDED_OPACITY = 0.45;

/** Id of the undrawn series that carries the mark areas and mark lines. */
export const OVERLAY_ID = "overlay";

export interface BuildArgs {
  table: Table;
  /** Only the encodings: a new title is not a new chart. */
  spec: Pick<ViewSpec, "encodings">;
  ctx: SchemaContext;
  style: TimeSeriesStyle;
  highlight: Interval[] | null;
  keep: Interval[] | null;
  window: Interval;
  playheadNs: number | null;
  hoverNs: number | null;
  utc: boolean;
  /** The time mode of the timeline, for Time without a time_format of its own. */
  mode: TimeMode;
  colors: ReturnType<typeof themeColors>;
  /** Width of the view in CSS pixels; limits the space of the Y labels. Unknown: no limit. */
  width?: number;
}

/** The parts of `intervals` inside `w`, sorted, overlaps merged. */
function clip(intervals: Interval[], w: Interval): Interval[] {
  const parts = intervals
    .map((i) => ({ t0_ns: Math.max(i.t0_ns, w.t0_ns), t1_ns: Math.min(i.t1_ns, w.t1_ns) }))
    .filter((i) => i.t1_ns > i.t0_ns)
    .sort((a, b) => a.t0_ns - b.t0_ns);
  const out: Interval[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && p.t0_ns <= last.t1_ns) last.t1_ns = Math.max(last.t1_ns, p.t1_ns);
    else out.push({ ...p });
  }
  return out;
}

/** The window minus `keep`: the time the conditions exclude. */
export function excluded(keep: Interval[], w: Interval): Interval[] {
  const out: Interval[] = [];
  let at = w.t0_ns;
  for (const k of clip(keep, w)) {
    if (k.t0_ns > at) out.push({ t0_ns: at, t1_ns: k.t0_ns });
    at = Math.max(at, k.t1_ns);
  }
  if (at < w.t1_ns) out.push({ t0_ns: at, t1_ns: w.t1_ns });
  return out;
}

/** The plot area in pixels of an option built here, for a view of `width` x `height`. */
export function plotArea(
  option: EChartsOption,
  width: number,
  height: number,
): { left: number; right: number; top: number; bottom: number } {
  const g = (option.grid ?? {}) as { left?: number; right?: number; top?: number; bottom?: number };
  return {
    left: g.left ?? GRID.left,
    right: width - (g.right ?? GRID.right),
    top: g.top ?? GRID.top,
    bottom: height - (g.bottom ?? GRID.bottom),
  };
}

/** The playhead and the linked hover as mark lines of the overlay series. */
export function overlayLines(
  playheadNs: number | null,
  hoverNs: number | null,
  colors: BuildArgs["colors"],
): unknown[] {
  const lines: unknown[] = [];
  if (playheadNs !== null) {
    lines.push({
      xAxis: playheadNs,
      lineStyle: { color: colors.accent, width: 1.5, type: "solid" },
    });
  }
  if (hoverNs !== null) {
    lines.push({ xAxis: hoverNs, lineStyle: { color: colors.text, width: 1, type: "dashed" } });
  }
  return lines;
}

/** Whether the Y field `field` is drawn as plain numbers, such as counts (isPlainSeries). */
function isPlain(field: string, { spec: { encodings }, ctx }: BuildArgs): boolean {
  return isPlainSeries(
    encodings.y.find((y) => y.field === field),
    encodings,
    ctx,
  );
}

/** The enum labels of an axis whose only field is an enum: its ticks are these. */
function enumLabels(fields: string[], a: BuildArgs): Map<number, string> | null {
  const [field, more] = fields;
  if (field === undefined || more !== undefined || isPlain(field, a)) return null;
  const info = a.ctx.field(field);
  return info?.ty === "enum" && info.enum_labels ? new Map(info.enum_labels) : null;
}

/** The name of axis `index`: its style label, else the units of its values; null for none. */
function axisName(index: number, fields: string[], a: BuildArgs): string | null {
  const withUnit = fields.filter((f) => !isPlain(f, a));
  const units = [...new Set(withUnit.map((f) => a.ctx.field(f)?.unit).filter((u) => !!u))];
  return axisLabel(a.style, index) ?? (units.join(", ") || null);
}

/** True for the second axis of a side, drawn beside the first one. */
const isOuter = (index: number) => index >= 2;
/** True for an axis on the right of the plot. */
const isRight = (index: number) => index % 2 === 1;

/** The room an axis takes: its margin, the distance of its name and the widest label drawn. */
interface AxisSpace {
  margin: number;
  nameGap: number;
  maxLabel: number;
}

/** The room axis `index` takes for drawn values from `lo` to `hi` (Infinity, -Infinity: none). */
function axisSpace(
  index: number,
  fields: string[],
  [lo, hi]: [number, number],
  a: BuildArgs,
): AxisSpace {
  const [min, max] = axisRange(a.style, index);
  // ECharts swaps ends in the wrong order (a fixed end beyond the data)
  const from = Math.min(min ?? lo, max ?? hi);
  const to = Math.max(min ?? lo, max ?? hi);
  const labels = enumLabels(fields, a);
  let texts: string[] = [];
  if (Number.isFinite(from) && Number.isFinite(to)) {
    texts = labels
      ? [...labels].filter(([v]) => v >= from - 1 && v <= to + 1).map(([, text]) => text)
      : // a fixed end is labelled too
        [...axisLabels(from, to), ...[min, max].filter((v) => v !== null)].map(formatNumber);
  }
  const widest = Math.max(0, ...texts.map((text) => textWidth(text, AXIS_FONT_PX)));
  const maxLabel = Math.min(MAX_LABEL_PX, (a.width ?? Infinity) * MAX_LABEL_SHARE);
  const shown = AXIS_LABEL_GAP_PX + Math.min(widest, maxLabel);
  // an outer axis lines up with nothing, so it takes only the room it needs
  const nameGap = Math.max(isOuter(index) ? 0 : NAME_GAP_PX, Math.ceil(shown) + 4);
  const needed =
    axisName(index, fields, a) === null ? shown + AXIS_LABEL_GAP_PX : nameGap + AXIS_FONT_PX + 4;
  const least = isOuter(index) ? 0 : isRight(index) ? GRID.rightAxis : GRID.left;
  const margin = Math.max(least, Math.ceil(needed / MARGIN_STEP_PX) * MARGIN_STEP_PX);
  return { margin, nameGap, maxLabel };
}

/** How an axis is drawn beside its room. */
interface AxisLook {
  /** Colour of the labels and the name. */
  color: string;
  /** Draws the horizontal grid lines of the plot. */
  grid: boolean;
  /** Distance from the plot: the room of the inner axis of its side. */
  offset: number;
  /** False: no room, only the scale of its lines. */
  show: boolean;
}

/** Axis `index` with the given Y fields. */
function yAxis(
  index: number,
  fields: string[],
  a: BuildArgs,
  space: AxisSpace,
  look: AxisLook,
): Record<string, unknown> {
  const { style, colors } = a;
  const label = axisName(index, fields, a);
  const [min, max] = axisRange(style, index);
  const labels = enumLabels(fields, a);
  return {
    type: "value",
    scale: true,
    position: isRight(index) ? "right" : "left",
    ...(look.offset > 0 ? { offset: look.offset } : {}),
    ...(look.show ? {} : { show: false }),
    ...(label ? { name: label, nameLocation: "middle", nameGap: space.nameGap } : {}),
    ...(min !== null ? { min } : {}),
    ...(max !== null ? { max } : {}),
    ...(labels ? { minInterval: 1 } : {}),
    nameTextStyle: { color: look.color },
    axisLine: { show: true, lineStyle: { color: colors.border } },
    axisLabel: {
      color: look.color,
      hideOverlap: true,
      width: space.maxLabel,
      overflow: "truncate",
      formatter: (v: number) => (labels ? (labels.get(v) ?? "") : formatNumber(v)),
    },
    splitLine: { show: look.grid, lineStyle: { color: colors.border, opacity: 0.5 } },
  };
}

function lineData(s: Series, values: number[]): [number, number | null][] {
  return s.t.map((t, i) => [t, orNull(values[i])]);
}

/**
 * The Y axes for the drawn values `extents` (lowest and highest per axis) with the margins they
 * need and how many are in use. Every axis up to the last one in use has an entry, so a series finds its axis by number.
 */
function yAxes(
  drawn: Series[],
  extents: [number, number][],
  a: BuildArgs,
): { left: number; right: number; count: number; axes: Record<string, unknown>[] } {
  const { spec, style, colors } = a;
  const fields: string[][] = Array.from({ length: MAX_Y_AXES }, () => []);
  for (const y of spec.encodings.y) fields[axisOf(style, y.field)]?.push(y.field);
  const used = fields.flatMap((f, index) => (f.length > 0 ? [index] : []));
  // a view without fields shows an empty left axis
  if (used.length === 0) used.push(0);
  const space = new Map(
    used.map((i) => [i, axisSpace(i, fields[i] ?? [], extents[i] ?? [Infinity, -Infinity], a)]),
  );

  const shown = new Set(used);
  const margin = (right: boolean) => {
    const side = [...shown].filter((i) => isRight(i) === right);
    // without an axis only the first (last) time label needs room
    if (side.length === 0) return GRID.right;
    return side.reduce((sum, i) => sum + (space.get(i)?.margin ?? 0), 0);
  };
  const most = (a.width ?? Infinity) * (1 - MIN_PLOT_SHARE);
  for (const i of [3, 2]) {
    if (shown.has(i) && shown.has(i - 2) && margin(false) + margin(true) > most) shown.delete(i);
  }

  /** The colour of an axis with one line beside other axes, else the text colour. */
  const colorOf = (index: number) => {
    const [field, more] = fields[index] ?? [];
    if (used.length < 2 || field === undefined || more !== undefined) return colors.text;
    const lines = drawn.filter((s) => s.field === field);
    if (lines.length > 1) return colors.text;
    return seriesColor(lines[0] ?? { field, split: null }, spec, colors);
  };

  // ECharts draws no grid lines for an axis whose lines are all switched off
  const hidden = new Set(a.style.hidden ?? []);
  const seen = new Set(drawn.filter((s) => !hidden.has(s.name)).map((s) => axisOf(style, s.field)));
  const gridAxis = used.find((i) => shown.has(i) && seen.has(i)) ?? used[0];

  const axes: Record<string, unknown>[] = [];
  for (let i = 0; i <= Math.max(...used); i++) {
    const own = space.get(i);
    axes.push(
      own
        ? yAxis(i, fields[i] ?? [], a, own, {
            color: colorOf(i),
            grid: i === gridAxis,
            offset: isOuter(i) ? (space.get(i - 2)?.margin ?? 0) : 0,
            show: shown.has(i),
          })
        : // the overlay is on axis 0, so it is there without fields too
          { type: "value", show: false },
    );
  }
  return { left: margin(false), right: margin(true), count: used.length, axes };
}

/** Number of axes with visible lines that an option built here does not draw, for want of room. */
export function undrawnAxes(option: EChartsOption): number {
  const axes = (option.yAxis ?? []) as { show?: boolean }[];
  const { selected = {} } = (option.legend ?? {}) as { selected?: Record<string, boolean> };
  const lines = ((option.series ?? []) as LineSeriesOption[]).filter(
    (s) => s.id !== OVERLAY_ID && selected[String(s.name)] !== false,
  );
  return new Set(lines.map((s) => s.yAxisIndex ?? 0).filter((i) => axes[i]?.show === false)).size;
}

/** The ECharts option of a time series view (see the module comment and docs/ui/README.md). */
export function buildTimeSeriesOption(a: BuildArgs): EChartsOption {
  const { table, spec, ctx, style, window: w, colors } = a;
  const meta = parseResultMeta(table);
  const drawn = drawnSeries(seriesOf(table), spec);
  const band = meta.downsampled && showRange(style);
  const hidden = new Set(style.hidden ?? []);

  const series: LineSeriesOption[] = [];
  // the drawn values per axis: [lowest, highest]
  const extents = Array.from({ length: MAX_Y_AXES }, (): [number, number] => [Infinity, -Infinity]);
  for (const whole of drawn) {
    const color = seriesColor(whole, spec, colors);
    const yAxisIndex = axisOf(style, whole.field);
    // sample and hold: the value stays until the next row
    const step: "end" | false = isOnChange(whole.field, ctx) ? "end" : false;
    const s = cutToWindow(whole, w, step === "end");
    if (!hidden.has(s.name)) {
      const extent = extents[yAxisIndex] as [number, number];
      for (const values of band ? [s.v, s.vMin, s.vMax] : [s.v]) {
        for (const v of values) {
          if (v < extent[0]) extent[0] = v;
          if (v > extent[1]) extent[1] = v;
        }
      }
    }
    const common = {
      type: "line" as const,
      name: s.name,
      yAxisIndex,
      step,
      connectNulls: false,
      showSymbol: false,
      symbol: "none",
      animation: false,
    };
    // The line first: the legend draws its icon from the first series of a name.
    series.push({
      ...common,
      id: `line:${s.name}`,
      color,
      z: 3,
      lineStyle: { width: 1.5, color },
      itemStyle: { color },
      emphasis: { disabled: true },
      data: lineData(s, s.v),
    });
    if (band) {
      // Two stacked areas: a transparent one up to v_min, the band of v_max - v_min on top.
      const stack = `band:${s.name}`;
      const diff = s.t.map((_, j) => (s.vMax[j] as number) - (s.vMin[j] as number));
      series.push(
        {
          ...common,
          id: `band-lo:${s.name}`,
          stack,
          stackStrategy: "all",
          silent: true,
          z: 1,
          lineStyle: { opacity: 0 },
          data: lineData(s, s.vMin),
        },
        {
          ...common,
          id: `band-hi:${s.name}`,
          stack,
          stackStrategy: "all",
          silent: true,
          z: 1,
          lineStyle: { opacity: 0 },
          areaStyle: { color, opacity: BAND_OPACITY },
          data: lineData(s, diff),
        },
      );
    }
  }

  const areas: unknown[] = [];
  for (const h of clip(a.highlight ?? [], w)) {
    areas.push([
      { xAxis: h.t0_ns, itemStyle: { color: colors.accent, opacity: HIGHLIGHT_OPACITY } },
      { xAxis: h.t1_ns },
    ]);
  }
  if (a.keep) {
    for (const x of excluded(a.keep, w)) {
      areas.push([
        { xAxis: x.t0_ns, itemStyle: { color: colors.border, opacity: EXCLUDED_OPACITY } },
        { xAxis: x.t1_ns },
      ]);
    }
  }
  const lines = overlayLines(a.playheadNs, a.hoverNs, colors);
  series.push({
    type: "line",
    id: OVERLAY_ID,
    name: OVERLAY_ID,
    data: [],
    silent: true,
    animation: false,
    markArea: { silent: true, animation: false, data: areas as never },
    markLine: {
      silent: true,
      animation: false,
      symbol: ["none", "none"],
      label: { show: false },
      data: lines as never,
    },
  });

  const y = yAxes(drawn, extents, a);

  const fmt = effectiveTimeFormat(spec.encodings.x, a.mode);
  // ECharts draws about 5 ticks: their step decides the digits of a clock label.
  const tickNs = (w.t1_ns - w.t0_ns) / 5;
  const timeText = (ns: number, stepNs: number) => formatTime(ns, fmt, ctx.startNs, a.utc, stepNs);
  const labels = new Map(drawn.map((s) => [s.name, seriesLabel(s, ctx)]));

  return {
    animation: false,
    grid: {
      left: y.left,
      right: y.right,
      top: GRID.top,
      bottom: GRID.bottom,
      containLabel: false,
      outerBoundsMode: "none",
    },
    legend: {
      type: "scroll",
      top: 4,
      data: drawn.map((s) => s.name),
      selected: selectedNames(
        drawn.map((s) => s.name),
        style.hidden ?? [],
      ),
      formatter: (name: string) => labels.get(name) ?? name,
      textStyle: { color: colors.text },
      inactiveColor: colors.border,
      pageTextStyle: { color: colors.text },
    },
    xAxis: {
      type: "value",
      min: w.t0_ns,
      max: w.t1_ns,
      // With one Y axis the line marks its zero; with more it would mark the zero of one of them only.
      axisLine: {
        lineStyle: { color: colors.border },
        ...(y.count > 1 ? { onZero: false } : {}),
      },
      axisLabel: {
        color: colors.text,
        hideOverlap: true,
        formatter: (v: number) => timeText(v, tickNs),
      },
      splitLine: { show: false },
      axisPointer: {
        show: true,
        snap: false,
        triggerTooltip: false,
        lineStyle: { color: colors.text, type: "dashed" },
        label: {
          show: true,
          backgroundColor: colors.panel,
          color: colors.text,
          // a millisecond step: three fraction digits on a clock
          formatter: (p: { value: unknown }) => timeText(Number(p.value), 1e6),
        },
      },
    },
    yAxis: y.axes,
    series,
  } as EChartsOption;
}

/** `option` with `lines` as the mark lines of its overlay series (for exports of the base option). */
export function withOverlayLines(option: EChartsOption, lines: unknown[]): EChartsOption {
  const series = (option.series ?? []) as LineSeriesOption[];
  return {
    ...option,
    series: series.map((s) =>
      s.id === OVERLAY_ID ? { ...s, markLine: { ...s.markLine, data: lines as never } } : s,
    ),
  };
}
