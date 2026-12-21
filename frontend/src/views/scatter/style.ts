// The free form style of a view of kind "scatter" (ViewSpec.style), documented in style.md.
import type { ViewSpec } from "../../model/generated/ViewSpec";

export interface ScatterStyle {
  /** Diameter of a point in CSS pixels without a Size field; missing: DEFAULT_POINT_SIZE. */
  point_size?: number;
  /** Fixed colour scale (Time: seconds since the session start); null: from the data. */
  color_range?: [number, number] | null;
  /** Split values switched off in the legend, by the name it shows. */
  hidden?: string[];
}

export const DEFAULT_POINT_SIZE = 6;
/** Larger points hide the chart. */
const MAX_POINT_SIZE = 40;

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const validPointSize = (v: unknown): v is number =>
  isNumber(v) && v >= 1 && v <= MAX_POINT_SIZE;

/** The style of a spec with only well typed keys (null reads as {}). */
export function readStyle(style: ViewSpec["style"] | null | undefined): ScatterStyle {
  const s = (style ?? {}) as { [K in keyof ScatterStyle]?: unknown };
  const out: ScatterStyle = {};
  if (validPointSize(s.point_size)) out.point_size = s.point_size;
  const r = s.color_range;
  if (Array.isArray(r) && r.length === 2 && isNumber(r[0]) && isNumber(r[1]) && r[0] < r[1]) {
    out.color_range = [r[0], r[1]];
  }
  if (Array.isArray(s.hidden)) out.hidden = s.hidden.filter((v) => typeof v === "string");
  return out;
}

/** The spec with `patch` merged into its style (other keys kept). */
export function withStyle(spec: ViewSpec, patch: Partial<ScatterStyle>): ViewSpec {
  return { ...spec, style: { ...(spec.style ?? {}), ...patch } } as ViewSpec;
}
