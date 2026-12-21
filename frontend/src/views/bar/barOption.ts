// The ECharts option of bars: one bar per bin or category, one series per split value or Y field.
import type { Table } from "apache-arrow";
import type { TFunction } from "i18next";
import type { CustomSeriesOption } from "echarts/charts";
import { themeColors } from "../../app/ui/themeColors";
import { i18nKey } from "../../i18n/keys";
import { isTime } from "../../model/fieldRef";
import type { Aggregate } from "../../model/generated/Aggregate";
import type { Encoding } from "../../model/generated/Encoding";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { effectiveTimeFormat, formatTime } from "../../model/time";
import type { EChartsOption } from "../common/echarts";
import {
  aggregateLine,
  aggregateName,
  axisValue,
  boolText,
  categoryIndex,
  cellsFromTable,
  fieldAxis,
  isNumeric,
  rangeLine,
  splitName,
  splitOrder,
  tooltipElement,
  unitOf,
  type Cell,
  type TimeDisplay,
  type TooltipTable,
} from "../common2d";
import { formatNumber } from "../timeseries/format";
import { readStyle } from "./style";

type RenderItem = NonNullable<CustomSeriesOption["renderItem"]>;

/** The aggregate the server uses for a Y field: the mean of numbers, the count of the rest. */
export const aggregateOf = (y: Encoding, ctx: SchemaContext): Aggregate =>
  y.aggregate ?? (isNumeric(y.field, ctx) ? "mean" : "count");

/** One series: its cells, and the Y field they show (none: the number of samples). */
export interface BarSeries {
  name: string;
  y: Encoding | null;
  cells: Cell[];
}

/** A row [x0, x1, from, to] as a bar, with an edge that keeps neighbours apart. */
const drawBar =
  (edge: string): RenderItem =>
  (_params, api) => {
    const a = api.coord([api.value(0), api.value(2)]) as [number, number];
    const b = api.coord([api.value(1), api.value(3)]) as [number, number];
    return {
      type: "rect",
      shape: {
        x: Math.min(a[0], b[0]),
        y: Math.min(a[1], b[1]),
        width: Math.abs(b[0] - a[0]),
        height: Math.abs(b[1] - a[1]),
      },
      style: { fill: api.visual("color"), stroke: edge, lineWidth: 1 },
    };
  };

/** Bins as rows [x0, x1, from, to]: side by side in their bin, or stacked away from zero. */
function binRows(series: BarSeries[], stack: boolean, x: string | undefined): number[][][] {
  const tops = new Map<string, number>();
  return series.map((s, i) =>
    s.cells.map((c) => {
      const [x0, x1] = [axisValue(x, c.x0), axisValue(x, c.x1)];
      if (stack) {
        const key = `${c.value < 0 ? "-" : "+"}${c.x0}`;
        const from = tops.get(key) ?? 0;
        tops.set(key, from + c.value);
        return [x0, x1, from, from + c.value];
      }
      const width = (x1 - x0) / series.length;
      return [x0 + i * width, x0 + (i + 1) * width, 0, c.value];
    }),
  );
}

/** Most labels on an axis of time. */
const MAX_TIME_TICKS = 8;

/** Edges of time bins in ms, every n-th so that they fit. A time axis of ECharts has its ticks at
 * round clock times, which are no edges of bins counted from the session start. */
function timeTicks(cells: Cell[]): number[] {
  const edges = [...new Set(cells.flatMap((c) => [c.x0, c.x1]))].sort((a, b) => a - b);
  const step = Math.ceil(edges.length / MAX_TIME_TICKS);
  return edges.filter((_, i) => i % step === 0).map((v) => v / 1e6);
}

/** True for a result of categories: they have a label, or at least no width. */
const isCategories = (cells: Cell[]) =>
  cells.length > 0 && (cells.some((c) => c.label !== null) || cells.every((c) => c.x0 === c.x1));

/**
 * The chart of `series` over X of the spec: bins as boxes from x0 to x1, categories side by side.
 * `valueLine` gives the tooltip line of the value, null when the number of samples says it all.
 */
export function barsOption(a: {
  series: BarSeries[];
  spec: ViewSpec;
  ctx: SchemaContext;
  tr: TFunction;
  time: TimeDisplay;
  stack: boolean;
  valueName: string;
  valueLine(s: BarSeries, c: Cell, timeText: (ns: number) => string): string | null;
  tips: TooltipTable[];
}): EChartsOption {
  const { series, spec, ctx, tr, time, stack } = a;
  const colors = themeColors();
  const { x } = spec.encodings;
  const field = x?.field;
  const format = effectiveTimeFormat(x, time.mode);
  const timeText = (ns: number) => formatTime(ns, format, ctx.startNs, time.utc);
  const all = series.flatMap((s) => s.cells);
  const categories = isCategories(all);
  const several = spec.encodings.split !== null || spec.encodings.y.length > 1;

  const isBool = field !== undefined && ctx.field(field)?.ty === "bool";
  const labelOf = (c: Cell) => (isBool ? boolText(c.x0 !== 0) : (c.label ?? formatNumber(c.x0)));
  // A text or a whole number has its rank in one result as x0: across results its label counts.
  const type = field === undefined ? undefined : ctx.field(field)?.ty;
  const ranked = categories && type !== "bool" && type !== "enum";
  const sameBin = (a: Cell, b: Cell) =>
    ranked ? a.label === b.label : a.x0 === b.x0 && a.x1 === b.x1;
  // by place, so two categories of one name stay two
  const places = [...new Set(all.map((c) => c.x0))].sort((p, q) => p - q);
  const names = new Map(all.map((c) => [c.x0, labelOf(c)]));
  const placeOf = new Map(places.map((v, i) => [v, i]));

  // the cell behind each item of each series, for the tooltip
  const shown: (Cell | undefined)[][] = categories
    ? series.map((s) => {
        const row = new Array<Cell | undefined>(places.length).fill(undefined);
        for (const c of s.cells) row[placeOf.get(c.x0) ?? 0] = c;
        return row;
      })
    : series.map((s) => s.cells);
  const rows = categories ? [] : binRows(series, stack, field);

  const value = {
    type: "value",
    name: a.valueName,
    nameLocation: "middle",
    nameGap: 44,
    nameTextStyle: { color: colors.text },
    axisLine: { show: true, onZero: false, lineStyle: { color: colors.border } },
    axisLabel: { color: colors.text, formatter: (v: number) => formatNumber(v) },
    splitLine: { show: true, lineStyle: { color: colors.border, opacity: 0.3 } },
  };
  const axis = fieldAxis({ encoding: x, ctx, colors, time, nameGap: 26 });
  const customValues = field !== undefined && isTime(field) ? timeTicks(all) : undefined;
  const ticks = customValues && {
    axisLabel: { ...axis.axisLabel, customValues },
    axisTick: { customValues },
  };
  const common = {
    name: axis.name,
    nameLocation: "middle",
    nameGap: 26,
    nameTextStyle: axis.nameTextStyle,
  };
  const option = {
    animation: false,
    useUTC: time.utc,
    grid: { left: 64, right: 24, top: 36, bottom: 44 },
    xAxis: categories
      ? {
          ...common,
          type: "category",
          data: places.map((v) => names.get(v) ?? ""),
          axisLine: { show: true, onZero: false, lineStyle: { color: colors.border } },
          axisLabel: { color: colors.text, hideOverlap: true },
        }
      : { ...axis, ...ticks },
    yAxis: value,
    legend: {
      show: several,
      type: "scroll",
      // no clicks: a hidden bar would leave a hole, or stacked bars floating above it
      selectedMode: false,
      left: 64,
      right: 24,
      top: 4,
      textStyle: { color: colors.text },
      data: several ? series.map((s) => s.name) : [],
    },
    tooltip: {
      trigger: "item",
      confine: true,
      backgroundColor: colors.panel,
      borderColor: colors.border,
      textStyle: { color: colors.text, fontSize: 12 },
      formatter: (p: { seriesIndex?: number; dataIndex?: number }) => {
        const s = series[p.seriesIndex ?? -1];
        const c = shown[p.seriesIndex ?? -1]?.[p.dataIndex ?? -1];
        if (!s || !c) return "";
        const split = spec.encodings.split !== null;
        const tipLines = a.tips.flatMap(({ encoding, table }) => {
          const same =
            table &&
            cellsFromTable(table).find((o) => sameBin(o, c) && (!split || o.split === c.split));
          if (!same) return [];
          return [
            aggregateLine(encoding.field, aggregateOf(encoding, ctx), same.value, ctx, timeText),
          ];
        });
        const bin =
          field === undefined
            ? null
            : categories
              ? tr(i18nKey.t("common2d.tooltip.field"), { field, value: labelOf(c) })
              : rangeLine(field, c.x0, c.x1, ctx, timeText);
        const lines = [
          split ? s.name : null,
          a.valueLine(s, c, timeText),
          ...tipLines,
          tr(i18nKey.t("common2d.tooltip.count"), { count: c.count }),
          bin,
        ];
        return tooltipElement(lines.filter((l) => l !== null));
      },
    },
    series: series.map((s, i) => {
      const shared = {
        name: s.name,
        itemStyle: {
          color: several ? colors.categorical[categoryIndex(i)] : colors.accent,
        },
      };
      if (categories) {
        return {
          ...shared,
          type: "bar",
          ...(stack ? { stack: "all" } : {}),
          data: shown[i]?.map((c) => c?.value ?? null),
        };
      }
      return {
        ...shared,
        type: "custom",
        clip: true,
        progressive: 0,
        encode: { x: [0, 1], y: [2, 3] },
        renderItem: drawBar(colors.bg),
        data: rows[i],
      };
    }),
  };
  return option as unknown as EChartsOption;
}

/** The series of a result: one per Y field, in the order of the shelf, or one per split value. */
function seriesOf(t: Table, spec: ViewSpec, ctx: SchemaContext, tr: TFunction): BarSeries[] {
  const { y, split } = spec.encodings;
  const cells = cellsFromTable(t);
  const of = (key: string | null) => cells.filter((c) => c.split === key);
  if (y.length > 1) {
    const labels = y.map((e) => ctx.field(e.field)?.label ?? e.field);
    return y.map((e, i) => {
      const label = labels[i] ?? e.field;
      // two fields of one label: their full names
      const unique = labels.filter((l) => l === label).length === 1;
      return { name: unique ? label : e.field, y: e, cells: of(e.field) };
    });
  }
  const only = y[0] ?? null;
  if (!split) return [{ name: "", y: only, cells }];
  return splitOrder(new Set(cells.map((c) => c.split))).map((key) => ({
    name: key === null ? tr(i18nKey.t("common2d.no_value")) : splitName(key, tr),
    y: only,
    cells: of(key),
  }));
}

/** What the value axis shows: the one aggregate with its unit, or the unit of several. */
function valueName(spec: ViewSpec, ctx: SchemaContext, tr: TFunction): string {
  const { y } = spec.encodings;
  const unit = (e: Encoding) => (aggregateOf(e, ctx) === "count" ? "" : unitOf(e.field, ctx));
  const [first] = y;
  if (!first) return tr(i18nKey.t("common2d.samples"));
  if (y.length > 1) return y.every((e) => unit(e) === unit(first)) ? unit(first) : "";
  const name = aggregateName(first.field, aggregateOf(first, ctx));
  return unit(first) ? `${name} (${unit(first)})` : name;
}

/** The chart of a bar result (several Y: `split` holds the Y field, docs of M3.4). */
export function barOption(
  t: Table,
  spec: ViewSpec,
  ctx: SchemaContext,
  tr: TFunction,
  time: TimeDisplay,
  view: { height: number; tips: TooltipTable[] } = { height: 400, tips: [] },
): EChartsOption {
  return barsOption({
    series: seriesOf(t, spec, ctx, tr),
    spec,
    ctx,
    tr,
    time,
    stack: readStyle(spec.style).stack === true,
    valueName: valueName(spec, ctx, tr),
    valueLine: ({ y }, c, timeText) => {
      if (!y || isTime(y.field)) return null;
      const aggregate = aggregateOf(y, ctx);
      return aggregate === "count" && spec.encodings.y.length === 1
        ? null
        : aggregateLine(y.field, aggregate, c.value, ctx, timeText);
    },
    tips: view.tips,
  });
}
