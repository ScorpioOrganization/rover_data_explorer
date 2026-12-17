// The free form style of a view of kind "map2d" (ViewSpec.style), documented in style.md. Every
// key is optional; values of the wrong type read as missing, unknown keys are kept.
import type { ViewSpec } from "../../model/generated/ViewSpec";

export interface Map2dOverlay {
  id: string;
  kind: "points" | "polyline";
  label: string;
  /** FieldRefs of the position. */
  x: string;
  y: string;
  visible: boolean;
}

export interface Map2dMarker {
  label: string;
  x: number;
  y: number;
}

export interface Map2dStyle {
  /** Goals and planned paths; missing: the candidates of the session (overlayCandidates). */
  overlays?: Map2dOverlay[];
  /** Labelled points; missing: DEFAULT_MARKERS. */
  markers?: Map2dMarker[];
  /** The robot at the playhead, default true. */
  robot?: boolean;
  /** Heatmap: cells with fewer samples are not drawn, default 1. */
  min_count?: number;
  /** Fixed colour scale (Time: seconds since the session start); null: from the data. */
  color_range?: [number, number] | null;
}

/** The origin of the map frame, where the rover starts. */
export const DEFAULT_MARKERS: Map2dMarker[] = [{ label: "Base", x: 0, y: 0 }];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function overlay(v: unknown): Map2dOverlay[] {
  if (!isRecord(v) || typeof v.x !== "string" || typeof v.y !== "string") return [];
  if (v.kind !== "points" && v.kind !== "polyline") return [];
  const label = typeof v.label === "string" ? v.label : v.x;
  const id = typeof v.id === "string" ? v.id : v.x;
  return [{ id, kind: v.kind, label, x: v.x, y: v.y, visible: v.visible !== false }];
}

function marker(v: unknown): Map2dMarker[] {
  if (!isRecord(v) || !isNumber(v.x) || !isNumber(v.y)) return [];
  return [{ label: typeof v.label === "string" ? v.label : "", x: v.x, y: v.y }];
}

/** The style of a spec with only well typed keys (null reads as {}). */
export function readStyle(style: ViewSpec["style"] | null | undefined): Map2dStyle {
  const s: Record<string, unknown> = isRecord(style) ? style : {};
  const out: Map2dStyle = {};
  if (Array.isArray(s.overlays)) {
    // ids name the layers, so a repeated one is dropped
    const seen = new Set<string>();
    out.overlays = s.overlays
      .flatMap(overlay)
      .filter((o) => !seen.has(o.id) && seen.add(o.id) !== undefined);
  }
  if (Array.isArray(s.markers)) out.markers = s.markers.flatMap(marker);
  if (typeof s.robot === "boolean") out.robot = s.robot;
  if (isNumber(s.min_count)) out.min_count = s.min_count;
  const r = s.color_range;
  if (Array.isArray(r) && r.length === 2 && isNumber(r[0]) && isNumber(r[1]) && r[0] < r[1]) {
    out.color_range = [r[0], r[1]];
  }
  return out;
}

/** The spec with `patch` merged into its style (other keys kept). */
export function withStyle(spec: ViewSpec, patch: Partial<Map2dStyle>): ViewSpec {
  return { ...spec, style: { ...(spec.style ?? {}), ...patch } } as ViewSpec;
}
