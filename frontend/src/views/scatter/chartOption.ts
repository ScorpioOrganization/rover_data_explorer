// The ECharts option of a scatter: points, or cells when the result is binned.
import type { Table } from "apache-arrow";
import type { TFunction } from "i18next";
import { themeColors } from "../../app/ui/themeColors";
import { i18nKey } from "../../i18n/keys";
import { isTime } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { effectiveTimeFormat, formatTime } from "../../model/time";
import type { EChartsOption } from "../common/echarts";
import { selectedNames } from "../common/legend";
import {
  OTHER_SPLIT,
  axisValue,
  categoryIndex,
  cellsFromTable,
  colorBar,
  drawCell,
  fieldAxis,
  isBinnedTable,
  numCol,
  onScale,
  pointColumns,
  readoutLines,
  splitName,
  splitOrder,
  strCol,
  tooltipElement,
  type TimeDisplay,
  type TooltipTable,
} from "../common2d";
import { DEFAULT_POINT_SIZE, readStyle } from "./style";

type Row = (number | null)[];

/** Diameter of a point of the smallest and the largest value of Size, in CSS pixels. */
const SIZES = [4, 16] as const;
/** Symbols that tell the split values apart when the colour shows the Color field. */
const SYMBOLS = ["circle", "rect", "triangle", "diamond", "roundRect", "pin", "arrow"];
/** Places in a row of a point: [x, y, colour, size, row of the result]; of a cell [x0, x1, y0, y1,
 * colour, index of the cell]. */
const POINT = { color: 2, size: 3, row: 4 };
const CELL = { color: 4, row: 5 };
/** Split values with a series of their own, as the server has for bars; the others share one. */
const MAX_SPLITS = 15;
/** Space right of the plot for the colour bar, and without one. */
const RIGHT = { bar: 96, plain: 24 };

/** Values from `min` to `max` as 4 to 16 px; no value is the smallest point. */
function sizeScale(values: (number | null)[]): (v: number | null | undefined) => number {
  let [min, max] = [Infinity, -Infinity];
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue;
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  const [small, large] = SIZES;
  return (v) => {
    if (v === null || v === undefined || !Number.isFinite(v)) return small;
    // one value only: the middle
    return max > min ? small + ((v - min) / (max - min)) * (large - small) : (small + large) / 2;
  };
}

/** A category has no width in the result; on the axis it takes the space of one. */
const ends = (from: number, to: number): [number, number] =>
  from === to ? [from - 0.5, to + 0.5] : [from, to];

/** The groups of the MAX_SPLITS values with most points, the others together as OTHER_SPLIT. */
function largest(groups: Map<string | null, Row[]>): Map<string | null, Row[]> {
  const named = [...groups].flatMap(([key, rows]) => (key === null ? [] : [{ key, rows }]));
  // by name for the same number of points, so the choice does not depend on the order of the rows
  named.sort((a, b) => b.rows.length - a.rows.length || (a.key < b.key ? -1 : 1));
  const rest = named.slice(MAX_SPLITS);
  if (rest.length === 0) return groups;
  const out = new Map<string | null, Row[]>(
    named.slice(0, MAX_SPLITS).map(({ key, rows }) => [key, rows]),
  );
  out.set(
    OTHER_SPLIT,
    // in the order of the result, as in the other groups
    rest.flatMap(({ rows }) => rows).sort((a, b) => (a[POINT.row] ?? 0) - (b[POINT.row] ?? 0)),
  );
  const none = groups.get(null);
  if (none) out.set(null, none);
  return out;
}

const splitText = (split: string | null, tr: TFunction) =>
  split === null ? tr(i18nKey.t("common2d.no_value")) : splitName(split, tr);

function pointSeries(
  t: Table,
  spec: ViewSpec,
  ctx: SchemaContext,
  tr: TFunction,
  colors: ReturnType<typeof themeColors>,
) {
  const { x, color, size, split } = spec.encodings;
  const y = spec.encodings.y[0];
  const style = readStyle(spec.style);
  const c = pointColumns(t);
  const sizes = size ? numCol(t, "size") : [];
  const splits = split ? strCol(t, "split") : [];
  const values = new Map<string | null, Row[]>();
  for (let i = 0; i < t.numRows; i++) {
    const [px, py] = [c.x[i], c.y[i]];
    if (typeof px !== "number" || typeof py !== "number") continue;
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    const key = splits[i] ?? null;
    const row = [
      axisValue(x?.field, px),
      axisValue(y?.field, py),
      color ? onScale(c.color[i] ?? null, spec, ctx, style.color_range) : null,
      sizes[i] ?? null,
      i,
    ];
    const rows = values.get(key);
    if (rows) rows.push(row);
    else values.set(key, [row]);
  }
  const groups = largest(values);
  const scale = sizeScale(sizes);
  return splitOrder(new Set(groups.keys())).flatMap((key, i) => {
    const rows = groups.get(key) ?? [];
    const common = {
      type: "scatter" as const,
      name: split ? splitText(key, tr) : "",
      clip: true,
      // drawn in one go: the progressive mode of large data has no tooltips
      progressive: 0,
      symbol: color && split ? SYMBOLS[i % SYMBOLS.length] : "circle",
      symbolSize: size
        ? (v: unknown) => scale((v as Row)[POINT.size])
        : (style.point_size ?? DEFAULT_POINT_SIZE),
    };
    const fill = split ? colors.categorical[categoryIndex(i)] : colors.accent;
    const item = (hex: string | undefined) => ({ color: hex, opacity: 0.8 });
    if (!color)
      return [{ colored: false, series: { ...common, itemStyle: item(fill), data: rows } }];
    // the colour bar would make a point without a value transparent
    const [known, unknown] = [
      rows.filter((r) => r[POINT.color] !== null),
      rows.filter((r) => r[POINT.color] === null),
    ];
    return [
      { colored: true, series: { ...common, itemStyle: item(colors.text), data: known } },
      { colored: false, series: { ...common, itemStyle: item(colors.border), data: unknown } },
    ].filter((s) => s.series.data.length > 0);
  });
}

/**
 * The chart of a result. The table decides between points and cells, not the spec: after a switch
 * the previous result stays until the next one is here. `view` has what only the page knows: its
 * height, for the colour bar, and the results of the Tooltip fields.
 */
export function scatterOption(
  t: Table,
  spec: ViewSpec,
  ctx: SchemaContext,
  tr: TFunction,
  time: TimeDisplay,
  view: { height: number; tips: TooltipTable[] } = { height: 400, tips: [] },
): EChartsOption {
  const colors = themeColors();
  const { x, color, split } = spec.encodings;
  const y = spec.encodings.y[0];
  const { color_range: range, hidden = [] } = readStyle(spec.style);
  const timed = [x, y, color].find((e) => e && isTime(e.field));
  const format = effectiveTimeFormat(timed, time.mode);
  const timeText = (ns: number) => formatTime(ns, format, ctx.startNs, time.utc);
  const binned = isBinnedTable(t);

  let series: { name?: string; data: Row[] }[];
  // the series the colour bar is for
  let colored: number[];
  if (binned) {
    const data = cellsFromTable(t).map((c, i) => [
      ...ends(c.x0, c.x1).map((v) => axisValue(x?.field, v)),
      ...ends(c.y0 ?? NaN, c.y1 ?? NaN).map((v) => axisValue(y?.field, v)),
      onScale(c.value, spec, ctx, range),
      i,
    ]);
    const cells = {
      type: "custom" as const,
      data,
      clip: true,
      progressive: 0,
      encode: { x: [0, 1], y: [2, 3] },
      itemStyle: { color: colors.accent },
      renderItem: drawCell,
    };
    series = [cells];
    colored = [0];
  } else {
    const points = pointSeries(t, spec, ctx, tr, colors);
    series = points.map((p) => p.series);
    colored = points.flatMap((p, i) => (p.colored ? [i] : []));
  }
  const bar =
    colored.length > 0
      ? colorBar(
          { spec, ctx, colors, height: view.height, range, binned, timeText },
          colored.flatMap((i) => series[i]?.data ?? []),
          binned ? CELL.color : POINT.color,
        )
      : undefined;
  const names = [...new Set(series.map((s) => s.name ?? ""))];
  const legend = !binned && split !== null;
  const splits = legend ? strCol(t, "split") : [];

  const option = {
    animation: false,
    useUTC: time.utc,
    grid: { left: 64, right: bar ? RIGHT.bar : RIGHT.plain, top: 36, bottom: 44 },
    xAxis: fieldAxis({ encoding: x, ctx, colors, time, nameGap: 26 }),
    yAxis: fieldAxis({ encoding: y, ctx, colors, time, nameGap: 44 }),
    ...(bar ? { visualMap: { ...bar, seriesIndex: colored } } : {}),
    legend: {
      show: legend,
      type: "scroll",
      left: 64,
      right: RIGHT.bar,
      top: 4,
      textStyle: { color: colors.text },
      data: legend ? names : [],
      selected: legend ? selectedNames(names, hidden) : {},
    },
    tooltip: {
      trigger: "item",
      confine: true,
      backgroundColor: colors.panel,
      borderColor: colors.border,
      textStyle: { color: colors.text, fontSize: 12 },
      formatter: (p: { value?: unknown }) => {
        const index = Array.isArray(p.value)
          ? (p.value as Row)[binned ? CELL.row : POINT.row]
          : null;
        if (typeof index !== "number") return "";
        const lines = readoutLines(t, index, spec, ctx, 0, view.tips, timeText);
        // the value of the point itself, which the series Other does not say
        return tooltipElement(legend ? [splitText(splits[index] ?? null, tr), ...lines] : lines);
      },
    },
    series,
  };
  return option as unknown as EChartsOption;
}
