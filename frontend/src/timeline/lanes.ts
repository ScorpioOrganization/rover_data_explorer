// Registry of the timeline lanes. A feature folder adds a lane from its register.ts (M2 lanes in
// timeline/register.ts; order 50 is kept for the voxel lane of M6).
import { useSyncExternalStore, type FC } from "react";
import type { TimeScale } from "./scale";

export interface LaneProps {
  scale: TimeScale;
  width: number;
  height: number;
}

export interface TimelineLaneDef {
  id: string;
  /** Position from the top, lowest first; equal orders keep the registration order. */
  order: number;
  /** i18n key of the name shown next to the lane. */
  label: string;
  /** Names of the rows of a lane with one row per topic, shown instead of `label`. */
  rows?(): string[];
  /**
   * Height in px; may be a getter (rows that depend on the workspace). Read on every render of
   * the timeline, like visible().
   */
  height: number;
  /**
   * Whether the lane is shown now. Called (with the height getter) while the timeline renders, so
   * it reads stores with getState(). It is up to date only when the timeline re-renders on a
   * change of what it reads: Timeline.tsx subscribes to the workspace views and conditions, the
   * session context, useEventLanes (the lanes of GET timeline-events, for example
   * voxel_validity:<entry>), and the time store's session and window. A lane that depends on any
   * other state must add a subscription there.
   */
  visible(): boolean;
  /** Draws the lane as SVG elements, at y 0 to `height` of its own group. */
  Component: FC<LaneProps>;
}

/** The state lane of the autonomy manager in GET timeline-events. */
export const AUTONOMY_STATE_LANE = "state:autonomy_manager_state.state";

let lanes: readonly TimelineLaneDef[] = [];
const listeners = new Set<() => void>();

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Adds a lane; a lane with the same id replaces the earlier one (at the new order). */
export function registerTimelineLane(l: TimelineLaneDef): void {
  const rest = lanes.filter((x) => x.id !== l.id);
  // stable sort: equal orders keep the registration order
  lanes = [...rest, l].sort((a, b) => a.order - b.order);
  for (const f of listeners) f();
}

/** The registered lanes by order (visible or not). */
export function useTimelineLanes(): TimelineLaneDef[] {
  return useSyncExternalStore(subscribe, () => lanes) as TimelineLaneDef[];
}

/**
 * The marker colour of a timeline event lane: "error" for the counter of errors_counter, "warn"
 * for warnings_counter, "other" for any other lane.
 */
export function markerKind(lane: string): "error" | "warn" | "other" {
  const m = /^counter:([^.]+)(\.|$)/.exec(lane);
  if (m?.[1] === "errors_counter") return "error";
  if (m?.[1] === "warnings_counter") return "warn";
  return "other";
}

/**
 * The name of a timeline event lane (`<kind>:<field>`, `<kind>:<field>@<element>` or
 * `<kind>:<entry>`) for the reader: the field reference or entry, and for an element of a list
 * `<field label> (<element>)`. Without a label the last part of the field path stands for it.
 */
export function eventLaneLabel(
  lane: string,
  labelOf: (field: string) => string | null | undefined = () => null,
): string {
  const name = lane.slice(lane.indexOf(":") + 1);
  // Field references hold no "@"; an element key may.
  const at = name.indexOf("@");
  if (at < 0) return name;
  const field = name.slice(0, at);
  const label = labelOf(field) ?? field.slice(field.lastIndexOf(".") + 1);
  return `${label} (${name.slice(at + 1)})`;
}
