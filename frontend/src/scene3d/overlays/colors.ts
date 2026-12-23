// The colours of the goals and planned paths: those the topics have on Map 2D.
import type { SchemaContext } from "../../model/schemaContext";
import { overlayCandidates } from "../../views/map2d/overlays";
import type { Vec3 } from "../protocol";
import type { OverlayColors } from "./messages";

/**
 * Map 2D colours its overlays by their place in overlayCandidates, which follows the schema, so a
 * topic keeps its colour whatever else has a message at a time.
 */
export function overlayColors(
  ctx: SchemaContext,
  poseEntry: string | null,
  palette: readonly Vec3[],
): OverlayColors {
  const colors: OverlayColors = { goals: {}, paths: {} };
  overlayCandidates(ctx, poseEntry ?? "").forEach((candidate, i) => {
    const color = palette[i % palette.length];
    if (!color) return;
    // the label is the topic, for the points and for the polylines of its message lists
    if (candidate.kind === "points") colors.goals[candidate.label] = color;
    else (colors.paths[candidate.label] ??= []).push(color);
  });
  return colors;
}
