// The free form style of a view of kind "events" (ViewSpec.style). Every key is optional; a missing
// key means its default. Unknown keys are kept as they are (another version may write them) and
// values of the wrong type read as missing.
import { isTime } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";

export interface EventsStyle {
  /**
   * Lane order by FieldRef: lanes listed here come first, in this order; the other Y fields
   * follow in shelf order. Default: shelf order.
   */
  laneOrder?: string[];
  /** Lanes (FieldRefs) that are not drawn. Default: none. */
  hidden?: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const texts = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;

/** The style of a spec with only well typed keys (style null or missing reads as {}). */
export function readStyle(style: ViewSpec["style"] | null | undefined): EventsStyle {
  const s: Record<string, unknown> = isRecord(style) ? style : {};
  const out: EventsStyle = {};
  const order = texts(s.laneOrder);
  if (order) out.laneOrder = order;
  const hidden = texts(s.hidden);
  if (hidden) out.hidden = hidden;
  return out;
}

/** Every lane of the spec, shown or not: its Y fields (Time left out, no repeats) in lane order. */
export function allLanes(spec: Pick<ViewSpec, "encodings">, style: EventsStyle): string[] {
  const ys = [...new Set(spec.encodings.y.map((e) => e.field).filter((f) => !isTime(f)))];
  const order = style.laneOrder ?? [];
  const rank = (f: string) => {
    const i = order.indexOf(f);
    return i < 0 ? order.length + ys.indexOf(f) : i;
  };
  return ys.sort((a, b) => rank(a) - rank(b));
}

/** The lanes drawn: allLanes without the hidden ones. */
export function shownLanes(spec: Pick<ViewSpec, "encodings">, style: EventsStyle): string[] {
  const hidden = new Set(style.hidden ?? []);
  return allLanes(spec, style).filter((f) => !hidden.has(f));
}

/**
 * The spec the server is asked for (ViewType.asked): only the lanes drawn. Null when there is
 * none, every lane hidden or no Y field.
 */
export function askedLanes(spec: ViewSpec): ViewSpec | null {
  const shown = new Set(shownLanes(spec, readStyle(spec.style)));
  if (shown.size === 0) return null;
  const y = spec.encodings.y.filter((e) => shown.has(e.field));
  if (y.length === spec.encodings.y.length) return spec;
  return { ...spec, encodings: { ...spec.encodings, y } };
}

/** The spec with `patch` merged into its style (other keys kept). */
export function withStyle(spec: ViewSpec, patch: Partial<EventsStyle>): ViewSpec {
  return { ...spec, style: { ...(spec.style ?? {}), ...patch } };
}

/**
 * The spec with style.hidden and style.laneOrder cut to its Y fields, so a field removed and added
 * again is shown (ViewType.keepStyleValid); `spec` itself when nothing is cut.
 */
export function keepLanesValid(spec: ViewSpec): ViewSpec {
  const style = readStyle(spec.style);
  const ys = new Set(spec.encodings.y.map((e) => e.field));
  const patch: Partial<EventsStyle> = {};
  for (const key of ["hidden", "laneOrder"] as const) {
    const list = style[key];
    if (list && list.some((f) => !ys.has(f))) patch[key] = list.filter((f) => ys.has(f));
  }
  return Object.keys(patch).length > 0 ? withStyle(spec, patch) : spec;
}
