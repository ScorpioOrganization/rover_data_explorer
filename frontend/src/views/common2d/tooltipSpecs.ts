// The queries for the fields on the Tooltip shelf of a view of points or cells.
import { baseEntry } from "../../builder/shelfLogic";
import { entryOf, isTime } from "../../model/fieldRef";
import type { Encoding } from "../../model/generated/Encoding";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import type { Layer } from "../common/layerQueries";

export interface TooltipLayer extends Layer {
  /** The encoding of the Tooltip shelf the query reads. */
  encoding: Encoding;
}

/**
 * One query per Tooltip field: the same view with the field as its colour. A result of points or
 * cells has no columns for the Tooltip shelf; with the same base topic on the same times these
 * queries give the same rows (or cells), so the tooltip can read the value at the row under the
 * mouse. The colour of the view goes to `size`, which keeps its topic in the query.
 */
export function tooltipSpecs(full: ViewSpec, ctx: SchemaContext): TooltipLayer[] {
  // the 2D views have one Y; more of them would count for the default base topic
  const spec = { ...full, encodings: { ...full.encodings, y: full.encodings.y.slice(0, 1) } };
  const e = spec.encodings;
  const base = baseEntry(spec, ctx);
  if (base === null) return [];
  const { method, tolerance_s } = spec.align ?? { method: "previous", tolerance_s: null };

  // The topics the main query reads on header stamps: one encoding of a field it uses is enough.
  const used = [e.x, ...e.y, e.color, e.size, e.split].filter((enc) => enc !== null);
  const stamped = new Set(
    [...used, ...e.tooltip]
      .filter((enc) => enc.use_stamp && used.some((u) => u.field === enc.field))
      .map((enc) => entryOf(enc.field)),
  );
  const onMainTimes = (enc: Encoding): Encoding =>
    isTime(enc.field) ? enc : { ...enc, use_stamp: stamped.has(entryOf(enc.field)) };

  const layers = new Map<string, TooltipLayer>();
  for (const encoding of e.tooltip) {
    if (isTime(encoding.field) || ctx.field(encoding.field) === undefined) continue;
    const id = `tooltip:${encoding.aggregate ?? ""}:${encoding.field}`;
    const encodings = {
      x: e.x && onMainTimes(e.x),
      y: e.y.map(onMainTimes),
      color: onMainTimes(encoding),
      size: e.color && onMainTimes({ ...e.color, aggregate: null }),
      split: null,
      tooltip: [],
    };
    layers.set(id, {
      id,
      encoding,
      spec: { ...spec, encodings, align: { base, method, tolerance_s } },
    });
  }
  return [...layers.values()];
}
