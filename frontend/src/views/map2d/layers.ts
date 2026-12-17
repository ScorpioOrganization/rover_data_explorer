// The queries of one map: its own data, the robot and the overlays.
import { entryOf, isChildField } from "../../model/fieldRef";
import type { Encoding } from "../../model/generated/Encoding";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import type { Layer } from "../common/layerQueries";
import { effectiveOverlays } from "./overlays";
import { readStyle } from "./style";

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
