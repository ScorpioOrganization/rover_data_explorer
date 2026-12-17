// What a scatter view can draw.
import { isTime } from "../../model/fieldRef";
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { emptyViewSpec } from "../../model/viewSpec";

const NUMERIC = new Set(["float", "int", "uint"]);
const VALUE = new Set([...NUMERIC, "enum", "bool"]);

/** A number field (not Time, not an enum). */
export const isNumeric = (field: string, ctx: SchemaContext) =>
  NUMERIC.has(ctx.field(field)?.ty ?? "");

/** A field with one number per record: a number, an enum code or a bool as 0 and 1. */
export const hasValue = (field: string, ctx: SchemaContext) =>
  VALUE.has(ctx.field(field)?.ty ?? "");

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
