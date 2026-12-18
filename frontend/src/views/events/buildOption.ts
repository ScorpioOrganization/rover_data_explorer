// The ECharts option of an events and states view: one lane per Y field, state bands as coloured
// rectangles and change markers as ticks (custom series), condition bands, playhead and linked
// hover lines as in the time series.
import type { Table } from "apache-arrow";
import type {
  CustomSeriesOption,
  CustomSeriesRenderItemAPI,
  CustomSeriesRenderItemParams,
  CustomSeriesRenderItemReturn,
  LineSeriesOption,
} from "echarts";
import type { themeColors } from "../../app/ui/themeColors";
import { numberColumn } from "../../data/arrow";
import i18n from "../../i18n";
import type { Interval } from "../../model/generated/Interval";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { effectiveTimeFormat, formatTime, type TimeMode } from "../../model/time";
import { markerKind } from "../../timeline/lanes";
import type { EChartsOption } from "../common/echarts";
import { textWidth } from "../common/textWidth";
import { OVERLAY_ID, excluded, overlayLines } from "../timeseries/buildOption";
import { formatNumber } from "../timeseries/format";
import { shownLanes, type EventsStyle } from "./style";

/**
 * Margins of the plot area in CSS pixels; the left margin holds the lane labels and is computed
 * from them (laneLabelWidth). The plot area is exactly the view minus these, so the renderer maps
 * mouse positions to times and lanes without asking the chart.
 */
export const GRID = { right: 24, top: 8, bottom: 28 };

/** Ids of the custom series of the bands and of the markers. */
export const BANDS_ID = "bands";
export const MARKERS_ID = "markers";

/** Font size of the lane and band labels. */
const LABEL_FONT_PX = 11;
/** Width of the enum badge after a lane label, with its gap. */
const BADGE_PX = 40;
/** Gap between a lane label and the plot. */
const LABEL_GAP_PX = 12;
/** Limits of the lane label column. */
const LABEL_MIN_PX = 64;
const LABEL_MAX_PX = 240;
/** Largest share of the view width the lane label column takes; longer labels are cut at their
 * start ("..manager_state.state"), the full name is in the hover tooltip and the inspector. */
const LABEL_SHARE = 0.38;
/** Share of a lane's height a band and a marker take. */
const BAND_SHARE = 0.6;
const MARKER_SHARE = 0.8;
/** Padding of the label inside a band, each side. */
const BAND_TEXT_PAD_PX = 4;
/** Narrowest band drawn, so a short state stays visible. */
const MIN_BAND_PX = 1;
/** Line width of a marker tick. */
const MARKER_PX = 2;
/** Opacity of the highlight bands and the excluded bands (as the time series). */
const HIGHLIGHT_OPACITY = 0.15;
const EXCLUDED_OPACITY = 0.45;

/** One row of an Events result: a band (t1 > t0) or a marker (t1 == t0). */
export interface EventItem {
  t0: number;
  t1: number;
  label: string;
  /** The value of the band or marker; null when the server sends none (a float or an unknown text). */
  value: number | null;
  /** The Tooltip fields at t0, as the server sends them: null without a sample. */
  tips: EventTip[];
}

/** The text of a Tooltip field at an event: a number without its unit, an enum label, a text. */
export interface EventTip {
  field: string;
  text: string | null;
}

/** Prefix of the columns of the Tooltip fields in an Events result. */
const TOOLTIP_PREFIX = "tooltip:";

export interface EventLane {
  /** The FieldRef of the lane. */
  field: string;
  /** Items ordered by t0. */
  items: EventItem[];
}

export interface BuildArgs {
  table: Table;
  /** Only the encodings: a new title is not a new chart. */
  spec: Pick<ViewSpec, "encodings">;
  ctx: SchemaContext;
  style: EventsStyle;
  window: Interval;
  keep: Interval[] | null;
  highlight: Interval[] | null;
  playheadNs: number | null;
  hoverNs: number | null;
  utc: boolean;
  /** The time mode of the timeline, for Time without a time_format of its own. */
  mode: TimeMode;
  colors: ReturnType<typeof themeColors>;
  /** Width of the view in CSS pixels; limits the lane label column. Unknown: no limit. */
  width?: number;
}

const byTable = new WeakMap<Table, Map<string, EventItem[]>>();

/** The rows of a result grouped by lane, each ordered by t0; rows without a time are skipped. */
function itemsByLane(table: Table): Map<string, EventItem[]> {
  const cached = byTable.get(table);
  if (cached) return cached;
  const out = new Map<string, EventItem[]>();
  const lanes = table.getChild("lane");
  const labels = table.getChild("label");
  const cols = ["t0_ns", "t1_ns", "value"];
  if (lanes && labels && cols.every((c) => table.getChild(c))) {
    const [t0, t1, value] = cols.map((c) => numberColumn(table, c)) as [
      Float64Array,
      Float64Array,
      Float64Array,
    ];
    const tips = table.schema.fields
      .filter((f) => f.name.startsWith(TOOLTIP_PREFIX))
      .map((f) => ({ field: f.name.slice(TOOLTIP_PREFIX.length), col: table.getChild(f.name) }));
    for (let i = 0; i < table.numRows; i++) {
      const a = t0[i] as number;
      const b = t1[i] as number;
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      const field = String(lanes.get(i) ?? "");
      let items = out.get(field);
      if (!items) out.set(field, (items = []));
      const v = value[i] as number;
      items.push({
        t0: a,
        t1: Math.max(a, b),
        label: String(labels.get(i) ?? ""),
        value: Number.isFinite(v) ? v : null,
        tips: tips.map(({ field, col }) => {
          const text: unknown = col?.get(i);
          return { field, text: text === null || text === undefined ? null : String(text) };
        }),
      });
    }
    for (const items of out.values()) items.sort((x, y) => x.t0 - y.t0);
  }
  byTable.set(table, out);
  return out;
}

/** The lanes drawn (shownLanes order) with their items; a lane without rows has no items. */
export function eventLanes(
  table: Table,
  spec: Pick<ViewSpec, "encodings">,
  style: EventsStyle,
): EventLane[] {
  const items = itemsByLane(table);
  return shownLanes(spec, style).map((field) => ({ field, items: items.get(field) ?? [] }));
}

/**
 * The item of a lane at `ns`: the marker nearest to it within `tolNs`, else the band that holds
 * it; null for none.
 */
export function itemAt(items: EventItem[], ns: number, tolNs: number): EventItem | null {
  let best: EventItem | null = null;
  for (const it of items) {
    if (it.t0 !== it.t1) continue;
    const d = Math.abs(it.t0 - ns);
    if (d <= tolNs && (best === null || d < Math.abs(best.t0 - ns))) best = it;
  }
  if (best) return best;
  return items.find((it) => it.t0 < it.t1 && it.t0 <= ns && ns < it.t1) ?? null;
}

/**
 * The value of a Tooltip field for reading: a float rounded as elsewhere, a number with the unit of
 * its field; `none` without a sample.
 */
export function tipText(tip: EventTip, ctx: SchemaContext, none: string): string {
  if (tip.text === null) return none;
  const info = ctx.field(tip.field);
  if (info?.ty !== "float" && info?.ty !== "int" && info?.ty !== "uint") return tip.text;
  // integers stay as sent: a large one has no exact JavaScript number
  const text = info.ty === "float" ? formatNumber(Number(tip.text)) : tip.text;
  return info.unit ? `${text} ${info.unit}` : text;
}

/** A small stable hash of a text, for the colour of a band without a value. */
function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** The colour of a band: the categorical colour of its value (cycling), else of its label. */
export function bandColor(item: EventItem, colors: BuildArgs["colors"]): string {
  const n = colors.categorical.length;
  if (n === 0) return colors.text;
  const i = item.value !== null ? item.value : hash(item.label);
  return colors.categorical[((i % n) + n) % n] ?? colors.text;
}

/** The colour of a marker of a lane: error for errors_counter, warn for warnings_counter. */
export function markerColor(field: string, colors: BuildArgs["colors"]): string {
  const kind = markerKind(`counter:${field}`);
  return kind === "error" ? colors.error : kind === "warn" ? colors.warn : colors.text;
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

/** True when the field of a lane is an enum (its label gets the enum badge). */
function isEnum(field: string, ctx: SchemaContext): boolean {
  return ctx.field(field)?.ty === "enum";
}

/**
 * Width of the lane label column: the longest label (and its badge), within the limits and, when
 * the view width is known, at most LABEL_SHARE of it.
 */
export function laneLabelWidth(fields: string[], ctx: SchemaContext, viewWidth?: number): number {
  let widest = 0;
  for (const f of fields) {
    widest = Math.max(widest, textWidth(f, LABEL_FONT_PX) + (isEnum(f, ctx) ? BADGE_PX : 0));
  }
  const max =
    viewWidth === undefined ? LABEL_MAX_PX : Math.min(LABEL_MAX_PX, viewWidth * LABEL_SHARE);
  return Math.ceil(Math.max(LABEL_MIN_PX, Math.min(max, widest + LABEL_GAP_PX)));
}

/** A label cut at its start to `px` pixels ("..manager_state.state"); its end is kept. */
function cutStart(text: string, px: number): string {
  if (textWidth(text, LABEL_FONT_PX) <= px) return text;
  let from = 1;
  while (from < text.length - 1 && textWidth(`..${text.slice(from)}`, LABEL_FONT_PX) > px) from++;
  return `..${text.slice(from)}`;
}

/** The plot rectangle of a custom series' coordinate system. */
function coordRect(params: CustomSeriesRenderItemParams) {
  return params.coordSys as unknown as { x: number; y: number; width: number; height: number };
}

/** The ECharts option of an events view (see the module comment and docs/ui/README.md). */
export function buildEventsOption(a: BuildArgs): EChartsOption {
  const { table, spec, ctx, style, window: w, colors } = a;
  const lanes = eventLanes(table, spec, style);
  const fields = lanes.map((l) => l.field);
  const left = laneLabelWidth(fields, ctx, a.width);

  const bands: { value: number[]; name: string; itemStyle: { color: string } }[] = [];
  const markers: { value: number[]; name: string; itemStyle: { color: string } }[] = [];
  lanes.forEach((lane, i) => {
    const tick = markerColor(lane.field, colors);
    for (const it of lane.items) {
      if (it.t1 > it.t0) {
        bands.push({
          value: [i, it.t0, it.t1],
          name: it.label,
          itemStyle: { color: bandColor(it, colors) },
        });
      } else {
        markers.push({ value: [i, it.t0], name: it.label, itemStyle: { color: tick } });
      }
    }
  });

  const renderBand = (
    params: CustomSeriesRenderItemParams,
    api: CustomSeriesRenderItemAPI,
  ): CustomSeriesRenderItemReturn => {
    const item = bands[params.dataIndex];
    if (!item) return null;
    const lane = api.value(0) as number;
    const start = api.coord([api.value(1), lane]) as number[];
    const end = api.coord([api.value(2), lane]) as number[];
    const h = (api.size?.([0, 1]) as number[])[1] ?? 0;
    const rect = coordRect(params);
    const x0 = Math.max(start[0] ?? 0, rect.x);
    const x1 = Math.min(end[0] ?? 0, rect.x + rect.width);
    if (x1 < x0) return null;
    const y = start[1] ?? 0;
    const shape = {
      x: x0,
      y: y - (h * BAND_SHARE) / 2,
      width: Math.max(MIN_BAND_PX, x1 - x0),
      height: h * BAND_SHARE,
    };
    const fits = shape.width > textWidth(item.name, LABEL_FONT_PX) + 2 * BAND_TEXT_PAD_PX;
    return {
      type: "group",
      children: [
        { type: "rect", shape, style: { fill: item.itemStyle.color } },
        ...(fits
          ? [
              {
                type: "text" as const,
                silent: true,
                style: {
                  text: item.name,
                  x: shape.x + BAND_TEXT_PAD_PX,
                  y,
                  verticalAlign: "middle" as const,
                  fill: colors.bg,
                  fontSize: LABEL_FONT_PX,
                },
              },
            ]
          : []),
      ],
    };
  };

  const renderMarker = (
    params: CustomSeriesRenderItemParams,
    api: CustomSeriesRenderItemAPI,
  ): CustomSeriesRenderItemReturn => {
    const item = markers[params.dataIndex];
    if (!item) return null;
    const [x = 0, y = 0] = api.coord([api.value(1), api.value(0)]) as number[];
    const rect = coordRect(params);
    if (x < rect.x || x > rect.x + rect.width) return null;
    const h = ((api.size?.([0, 1]) as number[])[1] ?? 0) * MARKER_SHARE;
    return {
      type: "line",
      shape: { x1: x, y1: y - h / 2, x2: x, y2: y + h / 2 },
      style: { stroke: item.itemStyle.color, lineWidth: MARKER_PX },
    };
  };

  const custom = {
    type: "custom" as const,
    silent: true,
    animation: false,
    clip: true,
  };
  const series: (CustomSeriesOption | LineSeriesOption)[] = [
    {
      ...custom,
      id: BANDS_ID,
      name: BANDS_ID,
      encode: { x: [1, 2], y: 0 },
      renderItem: renderBand,
      data: bands,
    },
    {
      ...custom,
      id: MARKERS_ID,
      name: MARKERS_ID,
      encode: { x: 1, y: 0 },
      renderItem: renderMarker,
      data: markers,
    },
  ];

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
      data: overlayLines(a.playheadNs, a.hoverNs, colors) as never,
    },
  });

  // the lanes have no X field: the time mode of the timeline, as the time series without a
  // time format
  const fmt = effectiveTimeFormat(spec.encodings.x, a.mode);
  // ECharts draws about 5 ticks: their step decides the digits of a clock label.
  const tickNs = (w.t1_ns - w.t0_ns) / 5;
  const timeText = (ns: number, stepNs: number) => formatTime(ns, fmt, ctx.startNs, a.utc, stepNs);
  const badge = i18n.t("events.lane.enumBadge");

  return {
    animation: false,
    grid: {
      left,
      right: GRID.right,
      top: GRID.top,
      bottom: GRID.bottom,
      containLabel: false,
      outerBoundsMode: "none",
    },
    xAxis: {
      type: "value",
      min: w.t0_ns,
      max: w.t1_ns,
      axisLine: { lineStyle: { color: colors.border } },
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
    yAxis: {
      type: "category",
      data: fields,
      inverse: true,
      axisLine: { show: true, lineStyle: { color: colors.border } },
      axisTick: { show: false },
      splitLine: { show: true, lineStyle: { color: colors.border, opacity: 0.5 } },
      axisLabel: {
        formatter: (field: string) => {
          const enumField = isEnum(field, ctx);
          const room = left - LABEL_GAP_PX - (enumField ? BADGE_PX : 0);
          const name = `{name|${cutStart(field, room)}}`;
          return enumField ? `${name} {badge|${badge}}` : name;
        },
        rich: {
          name: { color: colors.text, fontSize: LABEL_FONT_PX },
          badge: {
            color: colors.accent,
            borderColor: colors.accent,
            borderWidth: 1,
            borderRadius: 8,
            padding: [1, 4],
            fontSize: 10,
          },
        },
      },
    },
    series,
  } as EChartsOption;
}
