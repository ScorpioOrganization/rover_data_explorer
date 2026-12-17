// What a bar chart can draw, and what it asks the server for.
import { baseEntry } from "../../builder/shelfLogic";
import { entryOf, isTime } from "../../model/fieldRef";
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { emptyViewSpec } from "../../model/viewSpec";
import { hasValue, isCategorical, type TooltipLayer } from "../common2d";

/** A new bar chart starts empty. */
export const defaults = (): ViewSpec => emptyViewSpec("bar");

/** A field X can show: Time, a number in bins, or one bar per value. Lists have no bar. */
export const isBarX = (field: string, ctx: SchemaContext) =>
  isTime(field) || hasValue(field, ctx) || isCategorical(field, ctx);

/** True with an X, and only fields with a number on Y (or none: the number of samples). */
export function accepts(enc: Encodings, ctx: SchemaContext): boolean {
  if (!enc.x || !isBarX(enc.x.field, ctx)) return false;
  return enc.y.every((y) => hasValue(y.field, ctx));
}

/**
 * The spec to query, null without X. The result names the Y field of a bar in its split column, so
 * several Y leave no room for a Split, and a field can be there once.
 */
export function askedSpec(spec: ViewSpec): ViewSpec | null {
  const e = spec.encodings;
  if (!e.x) return null;
  const y = e.y.filter((enc, i) => e.y.findIndex((o) => o.field === enc.field) === i);
  const split = y.length > 1 ? null : e.split;
  if (y.length === e.y.length && split === e.split) return spec;
  return { ...spec, encodings: { ...e, y, split } };
}

/**
 * One query per Tooltip field: the same bars with the field on Y. The base topic stays the one of
 * the view (kept in the query by `size`, which bars do not read), so the bins hold the same times.
 */
export function barTooltipSpecs(spec: ViewSpec, ctx: SchemaContext): TooltipLayer[] {
  const e = spec.encodings;
  const base = baseEntry(spec, ctx);
  if (base === null) return [];
  const onBase = e.y.find((y) => entryOf(y.field) === base);
  const size = onBase ? { ...onBase, aggregate: null, bin: null } : null;
  const { method, tolerance_s } = spec.align ?? { method: "previous", tolerance_s: null };
  const layers = new Map<string, TooltipLayer>();
  for (const encoding of e.tooltip) {
    if (!hasValue(encoding.field, ctx)) continue;
    const id = `tooltip:${encoding.aggregate ?? ""}:${encoding.field}`;
    const encodings = { ...e, y: [encoding], color: null, size, tooltip: [] };
    layers.set(id, {
      id,
      encoding,
      spec: { ...spec, encodings, align: { base, method, tolerance_s } },
    });
  }
  return [...layers.values()];
}
