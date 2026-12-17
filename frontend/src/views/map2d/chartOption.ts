// The ECharts option of a map and the geometry of its plot area.
import type { Table } from "apache-arrow";
import type { themeColors } from "../../app/ui/themeColors";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import type { EChartsOption } from "../common/echarts";
import {
  cellsFromTable,
  colorBar,
  drawCell,
  isBinnedTable,
  numCol,
  onScale,
  pointColumns,
  readoutLines,
  tooltipElement,
  unitOf,
  type Bounds,
  type Cell,
  type RenderItem,
  type TooltipTable,
} from "../common2d";
import { formatNumber } from "../timeseries/format";
import { latestPolyline, pathSeriesData } from "./pathSeries";
import type { RobotPose } from "./robot";
import type { Map2dMarker, Map2dOverlay, Map2dStyle } from "./style";

/**
 * Margins of the plot area in CSS pixels; `right` holds the colour bar. The plot area is exactly
 * the view minus these (outerBoundsMode "none"), so pixels map to metres without asking the chart.
 */
export const GRID = { left: 64, right: 96, top: 36, bottom: 44 };

const PATH_WIDTH = 3;
const DEGREES = 180 / Math.PI;

/** The cells the style leaves (style.min_count, default 1). */
export function cellsOf(t: Table, style: Map2dStyle): Cell[] {
  return cellsFromTable(t, style.min_count ?? 1);
}

/**
 * The data of the main series. Points: [x, y, colour, row], a row of nulls between segments.
 * Cells: [x0, x1, y0, y1, colour, index]. The colour is clamped to a fixed colour range.
 */
export function mainRows(
  t: Table,
  spec: ViewSpec,
  ctx: SchemaContext,
  style: Map2dStyle,
): (number | null)[][] {
  if (isBinnedTable(t)) {
    return cellsOf(t, style).map((c, i) => [
      c.x0,
      c.x1,
      c.y0,
      c.y1,
      onScale(c.value, spec, ctx, style.color_range),
      i,
    ]);
  }
  let row = 0;
  return pathSeriesData(t).map(([x = null, y = null, color = null]) =>
    x === null && y === null
      ? [null, null, null, null]
      : [x, y, onScale(color, spec, ctx, style.color_range), row++],
  );
}

/** The smallest box around the main result, the overlays and the markers; infinite without any. */
export function dataBounds(main: Table, overlays: Table[], markers: Map2dMarker[]): Bounds {
  const b: Bounds = { x: [Infinity, -Infinity], y: [Infinity, -Infinity] };
  const add = (axis: "x" | "y", values: Iterable<number | null>) => {
    for (const v of values) {
      if (v === null || !Number.isFinite(v)) continue;
      b[axis][0] = Math.min(b[axis][0], v);
      b[axis][1] = Math.max(b[axis][1], v);
    }
  };
  for (const t of [main, ...overlays]) {
    const [xs, ys] = isBinnedTable(t)
      ? [
          ["x0", "x1"],
          ["y0", "y1"],
        ]
      : [["x"], ["y"]];
    for (const name of xs ?? []) add("x", numCol(t, name));
    for (const name of ys ?? []) add("y", numCol(t, name));
  }
  for (const m of markers) {
    add("x", [m.x]);
    add("y", [m.y]);
  }
  return b;
}

/**
 * The range to show inside `full` for the range the user zoomed to: the same centre, moved
 * inside, and the shape of `full`, so both axes keep one scale. The larger part of the two axes
 * counts: a zoom out that stops at the edge of one axis goes on with the other. Without a zoom
 * `full`.
 */
export function keepZoom(zoom: Bounds | null, full: Bounds): Bounds {
  if (!zoom) return full;
  const span = (r: [number, number]) => r[1] - r[0];
  const f = Math.min(1, Math.max(span(zoom.x) / span(full.x), span(zoom.y) / span(full.y)));
  const fit = (z: [number, number], all: [number, number]): [number, number] => {
    const size = f * span(all);
    const from = Math.min(Math.max((z[0] + z[1] - size) / 2, all[0]), all[1] - size);
    return [from, from + size];
  };
  return { x: fit(zoom.x, full.x), y: fit(zoom.y, full.y) };
}

/** Ids of the two zoom components, X and Y. */
export const ZOOM_IDS = ["zoomX", "zoomY"] as const;

/** The zoom components showing `range`. */
export function zoomTo(range: Bounds): { id: string; startValue: number; endValue: number }[] {
  return [
    { id: ZOOM_IDS[0], startValue: range.x[0], endValue: range.x[1] },
    { id: ZOOM_IDS[1], startValue: range.y[0], endValue: range.y[1] },
  ];
}

export interface LoadedOverlay {
  overlay: Map2dOverlay;
  /** Index of its categorical colour. */
  color: number;
  table: Table;
}

export interface MapArgs {
  table: Table | null;
  overlays: LoadedOverlay[];
  tips: TooltipTable[];
  spec: ViewSpec;
  ctx: SchemaContext;
  style: Map2dStyle;
  markers: Map2dMarker[];
  full: Bounds;
  height: number;
  colors: ReturnType<typeof themeColors>;
  timeText(ns: number): string;
}

const overlaySeriesId = (o: Map2dOverlay) => `overlay:${o.id}`;

/**
 * The line from the point before (its colour is the one of the later point), nothing where a
 * segment starts, a dot for a segment of one point. ECharts colours a line series by X or Y only,
 * hence a custom series.
 */
function drawPath(rows: (number | null)[][], noValue: string): RenderItem {
  return (params, api) => {
    const i = params.dataIndex;
    const row = rows[i];
    if (!row || typeof row[0] !== "number" || typeof row[1] !== "number") return null;
    const before = rows[i - 1];
    const color = row[2] === null ? noValue : (api.visual("color") as string);
    const p = api.coord([row[0], row[1]]) as [number, number];
    if (before && typeof before[0] === "number" && typeof before[1] === "number") {
      const q = api.coord([before[0], before[1]]) as [number, number];
      return {
        type: "line",
        shape: { x1: q[0], y1: q[1], x2: p[0], y2: p[1] },
        style: { stroke: color, lineWidth: PATH_WIDTH, lineCap: "round" },
      };
    }
    if (typeof rows[i + 1]?.[0] === "number") return null;
    return { type: "circle", shape: { cx: p[0], cy: p[1], r: PATH_WIDTH }, style: { fill: color } };
  };
}

/**
 * The map without what moves with the playhead: the series "robot" and the polylines are there
 * without data. movingOption draws them, so a playhead step does not draw the whole path again.
 */
export function buildMapOption(a: MapArgs): EChartsOption {
  const { table, spec, ctx, style, colors, full } = a;
  const rows = table ? mainRows(table, spec, ctx, style) : [];
  const binned = table !== null && isBinnedTable(table);
  const dimension = binned ? 4 : 2;
  const colored = binned || spec.encodings.color !== null;
  const bar = colored
    ? colorBar({ ...a, range: style.color_range, binned }, rows, dimension)
    : undefined;
  const overlayColor = (i: number) => colors.categorical[i % colors.categorical.length];

  const axis = (field: string | undefined, range: [number, number], nameGap: number) => {
    const unit = unitOf(field, ctx);
    const name = field?.split(".").at(-1) ?? "";
    return {
      type: "value" as const,
      min: range[0],
      max: range[1],
      name: unit ? `${name} (${unit})` : name,
      nameLocation: "middle" as const,
      nameGap,
      nameTextStyle: { color: colors.text },
      axisLine: { show: true, onZero: false, lineStyle: { color: colors.border } },
      axisLabel: {
        color: colors.text,
        hideOverlap: true,
        // the ends of the range are no round numbers
        showMinLabel: false,
        showMaxLabel: false,
        formatter: (v: number) => formatNumber(v),
      },
      splitLine: { show: true, lineStyle: { color: colors.border, opacity: 0.3 } },
    };
  };

  const main = {
    id: "main",
    type: "custom" as const,
    data: rows,
    clip: true,
    // drawn in one go: the progressive mode of large data has no tooltips
    progressive: 0,
    encode: binned ? { x: [0, 1], y: [2, 3] } : { x: 0, y: 1 },
    itemStyle: { color: colors.accent },
    renderItem: binned ? drawCell : drawPath(rows, colors.border),
  };
  const overlays = a.overlays.map(({ overlay, color, table: t }) => {
    const common = { id: overlaySeriesId(overlay), name: overlay.label, clip: true, z: 3 };
    if (overlay.kind === "polyline") {
      return {
        ...common,
        type: "line" as const,
        symbol: "none",
        silent: true,
        lineStyle: { color: overlayColor(color), width: 2, type: "dashed" as const },
        itemStyle: { color: overlayColor(color) },
        data: [],
      };
    }
    const c = pointColumns(t);
    return {
      ...common,
      type: "scatter" as const,
      symbol: "diamond",
      symbolSize: 13,
      itemStyle: { color: overlayColor(color), borderColor: colors.bg, borderWidth: 1 },
      data: c.x.map((x, i) => [x, c.y[i] ?? null, c.t[i] ?? null]),
    };
  });

  return {
    animation: false,
    grid: { ...GRID, outerBoundsMode: "none" },
    xAxis: axis(spec.encodings.x?.field, full.x, 26),
    yAxis: axis(spec.encodings.y[0]?.field, full.y, 44),
    dataZoom: [
      { id: ZOOM_IDS[0], type: "inside", xAxisIndex: 0, filterMode: "none" },
      { id: ZOOM_IDS[1], type: "inside", yAxisIndex: 0, filterMode: "none" },
    ],
    ...(bar ? { visualMap: bar } : {}),
    legend: {
      show: a.overlays.length > 0,
      left: GRID.left,
      top: 8,
      selectedMode: false,
      textStyle: { color: colors.text },
      data: a.overlays.map((o) => o.overlay.label),
    },
    tooltip: {
      trigger: "item",
      confine: true,
      backgroundColor: colors.panel,
      borderColor: colors.border,
      textStyle: { color: colors.text, fontSize: 12 },
      formatter: (p) => {
        const item = (Array.isArray(p) ? p[0] : p) as {
          seriesId?: string;
          seriesName?: string;
          name?: string;
          value?: unknown;
        };
        const value = Array.isArray(item.value) ? (item.value as (number | null)[]) : [];
        if (item.seriesId === "main" && table) {
          const index = value[binned ? 5 : 3];
          if (typeof index !== "number") return "";
          return tooltipElement(
            readoutLines(table, index, spec, ctx, style.min_count ?? 1, a.tips, a.timeText),
          );
        }
        if (item.seriesId === "markers") return tooltipElement([item.name ?? ""]);
        const time = value[2];
        const lines = [item.seriesName ?? ""];
        if (typeof time === "number") lines.push(a.timeText(time));
        return tooltipElement(lines);
      },
    },
    series: [
      main,
      ...overlays,
      {
        id: "markers",
        type: "scatter",
        clip: true,
        symbol: "pin",
        symbolSize: 22,
        z: 4,
        itemStyle: { color: colors.text },
        label: { show: true, position: "right", formatter: "{b}", color: colors.text },
        data: a.markers.map((m) => ({ name: m.label, value: [m.x, m.y] })),
      },
      {
        id: "robot",
        type: "scatter",
        clip: true,
        z: 5,
        itemStyle: { color: colors.accent, borderColor: colors.text, borderWidth: 1.5 },
        data: [],
      },
    ],
  };
}

/** The data of the series that follow the playhead. */
export function playheadSeries(
  overlays: LoadedOverlay[],
  robot: RobotPose | null,
  playheadNs: number,
): { id: string; data: unknown[] }[] {
  const lines = overlays
    .filter((o) => o.overlay.kind === "polyline")
    .map((o) => ({
      id: overlaySeriesId(o.overlay),
      data: latestPolyline(o.table, playheadNs) as unknown[],
    }));
  const data: unknown[] = [];
  if (robot) {
    const value = [robot.x, robot.y];
    // the triangle points up (yaw 90 degrees); ECharts turns counterclockwise, as yaw does
    data.push(
      robot.yaw === null
        ? { value, symbol: "circle", symbolSize: 13 }
        : {
            value,
            symbol: "triangle",
            symbolSize: [13, 20],
            symbolRotate: robot.yaw * DEGREES - 90,
          },
    );
  }
  return [...lines, { id: "robot", data }];
}

type MovingSeries = ReturnType<typeof playheadSeries>;

const withData = (option: EChartsOption, moving: MovingSeries) =>
  (option.series as { id?: string }[]).map((s) => ({ ...s, ...moving.find((m) => m.id === s.id) }));

/** The layer on top of the map `option`: only the series of `moving`, on the axes of `range`. */
export function movingOption(
  option: EChartsOption,
  moving: MovingSeries,
  range: Bounds,
): EChartsOption {
  const axis = ([min, max]: [number, number]) => ({ type: "value", show: false, min, max });
  return {
    animation: false,
    grid: option.grid,
    xAxis: axis(range.x),
    yAxis: axis(range.y),
    series: withData(option, moving).filter((s) => moving.some((m) => m.id === s.id)),
  } as EChartsOption;
}

/** The whole map as one option, for an image: the series of `moving` filled, zoomed to `range`. */
export function imageOption(
  option: EChartsOption,
  moving: MovingSeries,
  range: Bounds,
): EChartsOption {
  const zoom = zoomTo(range);
  const dataZoom = (option.dataZoom as object[]).map((z, i) => ({ ...z, ...zoom[i] }));
  return { ...option, series: withData(option, moving), dataZoom } as EChartsOption;
}
