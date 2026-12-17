// What a scatter view can draw.
import { isTime } from "../../model/fieldRef";
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { emptyViewSpec } from "../../model/viewSpec";
import { hasValue } from "../common2d";

/** A field an axis or the colour can show: one with a number, or Time. */
export const isDrawable = (field: string, ctx: SchemaContext) =>
  isTime(field) || hasValue(field, ctx);

/** No pair of fields is worth more than another: a new scatter starts empty. */
export const defaults = (): ViewSpec => emptyViewSpec("scatter");

/** True with one X and one Y that can be drawn. */
export function accepts(enc: Encodings, ctx: SchemaContext): boolean {
  const [y] = enc.y;
  if (!enc.x || !y || enc.y.length !== 1) return false;
  return isDrawable(enc.x.field, ctx) && isDrawable(y.field, ctx);
}

/** Whether the spec asks for cells: a bin on X or Y. */
export const isBinned = (spec: ViewSpec) =>
  spec.encodings.x?.bin != null || spec.encodings.y[0]?.bin != null;

/**
 * The spec to query: none without X or Y, cells without Split and Size (cells of several split
 * values would cover each other).
 */
export function askedSpec(spec: ViewSpec): ViewSpec | null {
  const e = spec.encodings;
  if (!e.x || e.y.length === 0) return null;
  if (!isBinned(spec) || (!e.split && !e.size)) return spec;
  return { ...spec, encodings: { ...e, split: null, size: null } };
}
