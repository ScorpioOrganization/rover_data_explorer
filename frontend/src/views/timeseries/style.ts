// The free form style of a view of kind "timeseries" (ViewSpec.style). Every key is optional; a
// missing key means its default. Unknown keys are kept as they are (another version may write
// them) and values of the wrong type read as missing.
import type { ViewSpec } from "../../model/generated/ViewSpec";

/** A range of an axis: [min, max], null = automatic from the data. */
export type AxisRange = [number | null, number | null];

export interface TimeSeriesStyle {
  /** Axis per Y field (FieldRef): 0 = left (default), 1 = second Y axis on the right. */
  axes?: Record<string, 0 | 1>;
  /** Series switched off in the legend (series names as in the result: "<field>", "<field>|<split>"). */
  hidden?: string[];
  /** Labels of the left and right axis; null = the units of the axis' fields. */
  yLabel?: [string | null, string | null];
  /** Ranges of the left and right axis; null ends are automatic. */
  yRange?: [AxisRange, AxisRange];
  /** Draw the min/max band of each series when the result is downsampled. Default true. */
  showRange?: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const numOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const textOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

function pair<T>(v: unknown, item: (x: unknown) => T): [T, T] | undefined {
  return Array.isArray(v) && v.length === 2 ? [item(v[0]), item(v[1])] : undefined;
}

/** The style of a spec with only well typed keys (style null or missing reads as {}). */
export function readStyle(style: ViewSpec["style"] | null | undefined): TimeSeriesStyle {
  const s: Record<string, unknown> = isRecord(style) ? style : {};
  const out: TimeSeriesStyle = {};
  if (isRecord(s.axes)) {
    const axes: Record<string, 0 | 1> = {};
    for (const [field, axis] of Object.entries(s.axes)) {
      if (axis === 0 || axis === 1) axes[field] = axis;
    }
    out.axes = axes;
  }
  if (Array.isArray(s.hidden)) {
    out.hidden = s.hidden.filter((x): x is string => typeof x === "string");
  }
  const yLabel = pair(s.yLabel, textOrNull);
  if (yLabel) out.yLabel = yLabel;
  const yRange = pair(s.yRange, (r) => pair(r, numOrNull) ?? ([null, null] as AxisRange));
  if (yRange) out.yRange = yRange;
  if (typeof s.showRange === "boolean") out.showRange = s.showRange;
  return out;
}

/** The axis of a Y field: 0 (left) unless style.axes says 1. */
export function axisOf(style: TimeSeriesStyle, field: string): 0 | 1 {
  return style.axes?.[field] === 1 ? 1 : 0;
}

/** style.showRange, default true. */
export function showRange(style: TimeSeriesStyle): boolean {
  return style.showRange ?? true;
}

/** The spec with `patch` merged into its style (other keys kept). */
export function withStyle(spec: ViewSpec, patch: Partial<TimeSeriesStyle>): ViewSpec {
  return { ...spec, style: { ...(spec.style ?? {}), ...patch } };
}
