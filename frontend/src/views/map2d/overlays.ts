// The goals and planned paths a map can show on top of its own data.
import { entryOf } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { positionOf } from "./defaults";
import { readStyle, type Map2dOverlay } from "./style";

/**
 * The other topics with a position in their main table as points (visible when the name says
 * goal), and the child tables of positions (the poses of a nav_msgs/Path) as polylines.
 */
export function overlayCandidates(ctx: SchemaContext, mainEntry: string): Map2dOverlay[] {
  const points: Map2dOverlay[] = [];
  const lines: Map2dOverlay[] = [];
  for (const topic of ctx.schema.topics) {
    if (topic.entry === mainEntry) continue;
    const p = positionOf(topic.fields);
    if (p) {
      const visible = topic.entry.includes("goal");
      points.push({ id: topic.entry, kind: "points", label: topic.entry, ...p, visible });
    }
    for (const child of topic.children) {
      const c = positionOf(child.fields);
      if (c) {
        lines.push({ id: child.table, kind: "polyline", label: topic.entry, ...c, visible: true });
      }
    }
  }
  return [...points, ...lines];
}

/**
 * The overlays of a view: those of its style, then the candidates the style does not name,
 * switched off. Without a list in the style, the candidates as they are.
 */
export function effectiveOverlays(spec: ViewSpec, ctx: SchemaContext): Map2dOverlay[] {
  const x = spec.encodings.x;
  const candidates = overlayCandidates(ctx, (x && entryOf(x.field)) ?? "");
  const own = readStyle(spec.style).overlays;
  if (!own) return candidates;
  const rest = candidates
    .filter((c) => !own.some((o) => o.x === c.x && o.y === c.y))
    .map((c) => ({ ...c, visible: false }));
  return [...own, ...rest];
}
