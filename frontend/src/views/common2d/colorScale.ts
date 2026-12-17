// The colour of points and cells by the Color field of a view.
import type { themeColors } from "../../app/ui/themeColors";
import { isTime } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { formatNumber, formatValue } from "../timeseries/format";
import { VIRIDIS } from "./colors";
import { boolText, isState } from "./values";

const COLOR_BAR_HEIGHT = 140;

/** Whether the colour of the view is a time (a count of times is a number). */
function colorIsTime(spec: ViewSpec): boolean {
  const c = spec.encodings.color;
  return c !== null && isTime(c.field) && c.aggregate !== "count";
}

/** A value of the result on the colour scale: Time in seconds since the session start. */
export function colorValue(v: number, spec: ViewSpec, ctx: SchemaContext): number {
  return colorIsTime(spec) ? (v - ctx.startNs) / 1e9 : v;
}

/** A value as it is coloured: null without one, the nearer end outside a fixed `range`. */
export function onScale(
  v: number | null,
  spec: ViewSpec,
  ctx: SchemaContext,
  range: [number, number] | null | undefined,
): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  const c = colorValue(v, spec, ctx);
  return range ? Math.min(Math.max(c, range[0]), range[1]) : c;
}

export interface ColorBarArgs {
  spec: ViewSpec;
  ctx: SchemaContext;
  colors: ReturnType<typeof themeColors>;
  /** Height of the view in CSS pixels. */
  height: number;
  /** The fixed range of the style. */
  range: [number, number] | null | undefined;
  /** The rows are cells: their values are aggregates. */
  binned: boolean;
  timeText(ns: number): string;
}

/**
 * The colour bar (an ECharts visualMap of the first series) over the values of column `dimension`
 * of `rows`; none without a value.
 */
export function colorBar(a: ColorBarArgs, rows: (number | null)[][], dimension: number) {
  const { spec, ctx, colors } = a;
  let [min, max] = [Infinity, -Infinity];
  for (const row of rows) {
    const v = row[dimension];
    if (typeof v !== "number") continue;
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  if (a.range) [min, max] = a.range;
  if (!(min <= max)) return undefined;
  const c = spec.encodings.color;
  const text = (v: number) => {
    if (colorIsTime(spec)) return a.timeText(ctx.startNs + v * 1e9);
    // without a colour field a cell shows its number of samples
    if (!c || c.aggregate === "count" || isTime(c.field)) return formatNumber(v);
    return a.binned && isState(c.field, ctx)
      ? formatNumber(v)
      : formatValue(v, c.field, ctx, boolText);
  };
  return {
    type: "continuous" as const,
    dimension,
    seriesIndex: 0,
    min,
    // one value only: any range around it gives it a colour
    max: max > min ? max : min + 1,
    calculable: false,
    hoverLink: false,
    inRange: { color: [...VIRIDIS] },
    right: 8,
    top: "middle",
    itemHeight: Math.max(20, Math.min(COLOR_BAR_HEIGHT, a.height - 120)),
    text: [text(max), text(min)],
    textStyle: { color: colors.text },
  };
}
