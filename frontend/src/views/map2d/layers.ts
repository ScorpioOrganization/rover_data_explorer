// The queries of one map: its own data, the robot and the overlays, plus one per Tooltip field.
import { baseEntry } from "../../builder/shelfLogic";
import { entryOf, isChildField, isTime } from "../../model/fieldRef";
import type { Encoding } from "../../model/generated/Encoding";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { effectiveOverlays } from "./overlays";
import { readStyle } from "./style";

export interface Layer {
  id: string;
  spec: ViewSpec;
}

const plain = (field: string, use_stamp = false): Encoding => ({
  field,
  aggregate: null,
  bin: null,
  time_format: null,
  use_stamp,
});

/** Layer id of an overlay; the prefix keeps an overlay named "robot" apart from the robot. */
export const overlayLayerId = (id: string) => `overlay:${id}`;

/**
 * Points of X and Y as context for the map: one topic, no bins. It shows what that topic said,
 * so the conditions of the view and the workspace do not hide it.
 */
function contextSpec(spec: ViewSpec, x: Encoding, y: Encoding, color: string | null): ViewSpec {
  return {
    ...spec,
    encodings: {
      x,
      y: [y],
      color: color === null ? null : plain(color, x.use_stamp),
      size: null,
      split: null,
      tooltip: [],
    },
    align: null,
    filters: [],
    ignore_workspace_conditions: true,
  };
}

/**
 * The layers of a map in drawing order: "main" (the spec itself), "robot" (the points of X and Y
 * with the derived yaw as colour; unless switched off) and every visible overlay whose fields the
 * session has.
 */
export function layerSpecs(spec: ViewSpec, ctx: SchemaContext): Layer[] {
  const layers: Layer[] = [{ id: "main", spec }];
  const { x } = spec.encodings;
  const y = spec.encodings.y[0];
  // a child table (the poses of a path) is not where the robot is
  if (x && y && readStyle(spec.style).robot !== false && !isChildField(x.field)) {
    const topic = ctx.topic(entryOf(x.field) ?? "");
    const yaw = topic?.fields.find((f) => f.derived && f.field.endsWith(".yaw"))?.field ?? null;
    layers.push({
      id: "robot",
      spec: contextSpec(spec, plain(x.field, x.use_stamp), plain(y.field, y.use_stamp), yaw),
    });
  }
  for (const o of effectiveOverlays(spec, ctx)) {
    if (!o.visible || !ctx.field(o.x) || !ctx.field(o.y)) continue;
    layers.push({
      id: overlayLayerId(o.id),
      spec: contextSpec(spec, plain(o.x), plain(o.y), null),
    });
  }
  return layers;
}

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
  // a map has one Y; more of them would count for the default base topic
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
