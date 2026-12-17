// What a histogram can draw.
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { emptyViewSpec } from "../../model/viewSpec";
import { hasValue } from "../common2d";

/** A new histogram starts empty. */
export const defaults = (): ViewSpec => emptyViewSpec("histogram");

/** True with a field with a number on X and nothing on Y. */
export const accepts = (enc: Encodings, ctx: SchemaContext): boolean =>
  enc.x !== null && hasValue(enc.x.field, ctx) && enc.y.length === 0;

/** Only X: a histogram counts the samples of one field (the server refuses a Y). */
export function askedSpec(spec: ViewSpec): ViewSpec | null {
  const { x } = spec.encodings;
  if (!x) return null;
  const encodings = { x, y: [], color: null, size: null, split: null, tooltip: [] };
  return { ...spec, encodings };
}
