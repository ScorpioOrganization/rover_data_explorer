// The free form style of a view of kind "timeseries" (ViewSpec.style). Every key is optional; a
// missing key means its default. Unknown keys are kept as they are (another version may write
// them) and values of the wrong type read as missing.
import type { ViewSpec } from "../../model/generated/ViewSpec";

/** A range of an axis: [min, max], null = automatic from the data. */
export type AxisRange = [number | null, number | null];

/** Most Y axes of a view: two on each side; more leave no room for the plot. */
export const MAX_Y_AXES = 4;

export interface TimeSeriesStyle {
  /** Axis per Y field (FieldRef): 0 left (default), 1 right, 2 second left, 3 second right. */
  axes?: Record<string, number>;
  /** Series switched off in the legend (series names as in the result: "<field>", "<field>|<split>"). */
  hidden?: string[];
  /** Labels by axis, two to four entries; null = the units of the axis' fields. */
  yLabel?: (string | null)[];
  /** Ranges by axis, two to four entries; null ends are automatic. */
  yRange?: AxisRange[];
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

/** A list with an entry per axis: two (all 0.1 had) to MAX_Y_AXES entries. */
function perAxis<T>(v: unknown, item: (x: unknown) => T): T[] | undefined {
  return Array.isArray(v) && v.length >= 2 && v.length <= MAX_Y_AXES ? v.map(item) : undefined;
}

/** `list` without the empty entries at its end, but at least two entries. */
function trim<T>(list: T[], empty: (x: T) => boolean): T[] {
  let n = list.length;
  while (n > 2 && empty(list[n - 1] as T)) n--;
  return list.slice(0, n);
}
export const trimLabels = (labels: (string | null)[]) => trim(labels, (x) => x === null);
export const trimRanges = (ranges: AxisRange[]) =>
  trim(ranges, ([min, max]) => min === null && max === null);

/** The style of a spec with only well typed keys (style null or missing reads as {}). */
export function readStyle(style: ViewSpec["style"] | null | undefined): TimeSeriesStyle {
  const s: Record<string, unknown> = isRecord(style) ? style : {};
  const out: TimeSeriesStyle = {};
  if (isRecord(s.axes)) {
    const axes: Record<string, number> = {};
    for (const [field, axis] of Object.entries(s.axes)) {
      if (typeof axis === "number" && Number.isInteger(axis) && axis >= 0 && axis < MAX_Y_AXES) {
        axes[field] = axis;
      }
    }
    out.axes = axes;
  }
  if (Array.isArray(s.hidden)) {
    out.hidden = s.hidden.filter((x): x is string => typeof x === "string");
  }
  const yLabel = perAxis(s.yLabel, textOrNull);
  if (yLabel) out.yLabel = yLabel;
  const yRange = perAxis(s.yRange, (r) => pair(r, numOrNull) ?? ([null, null] as AxisRange));
  if (yRange) out.yRange = yRange;
  if (typeof s.showRange === "boolean") out.showRange = s.showRange;
  return out;
}

/** The axis of a Y field: 0 (left) unless style.axes has another. */
export function axisOf(style: TimeSeriesStyle, field: string): number {
  return style.axes?.[field] ?? 0;
}

/** The label set for `axis`, null for none. */
export function axisLabel(style: TimeSeriesStyle, axis: number): string | null {
  return style.yLabel?.[axis] ?? null;
}

/** The range set for `axis`; null ends are automatic. */
export function axisRange(style: TimeSeriesStyle, axis: number): AxisRange {
  return style.yRange?.[axis] ?? [null, null];
}

/** style.showRange, default true. */
export function showRange(style: TimeSeriesStyle): boolean {
  return style.showRange ?? true;
}

/** The spec with `patch` merged into its style (other keys kept). */
export function withStyle(spec: ViewSpec, patch: Partial<TimeSeriesStyle>): ViewSpec {
  return { ...spec, style: { ...(spec.style ?? {}), ...patch } };
}
