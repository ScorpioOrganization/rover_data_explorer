// Where the robot is at the playhead.
import type { Table } from "apache-arrow";
import { pointColumns } from "../common2d";
import { rowAt } from "./pathSeries";

export interface RobotPose {
  x: number;
  y: number;
  /** Heading in rad, counterclockwise from the x axis; null when the topic has none. */
  yaw: number | null;
}

/**
 * Whether the pose sample of `timeNs` still says where the robot is at `playheadNs`. `continues`:
 * the next sample belongs to the same segment, so the topic was not silent between them. The 3D
 * view follows the same rule.
 */
export function isHeld(
  timeNs: number,
  playheadNs: number,
  holdNs: number,
  continues: boolean,
): boolean {
  return continues || playheadNs - timeNs <= holdNs;
}

/**
 * The last pose at or before the playhead; null without one or when it is older than `holdNs`
 * (the topic was silent). Between two points of one segment the topic was not silent, however far
 * apart the points of a thinned result are.
 */
export function robotAt(t: Table, playheadNs: number, holdNs: number): RobotPose | null {
  const c = pointColumns(t);
  const i = rowAt(c, playheadNs);
  if (i < 0) return null;
  const [x, y, time] = [c.x[i], c.y[i], c.t[i]];
  if (typeof x !== "number" || typeof y !== "number" || typeof time !== "number") return null;
  const continues = i + 1 < t.numRows && c.segment[i + 1] === c.segment[i];
  if (!isHeld(time, playheadNs, holdNs, continues)) return null;
  return { x, y, yaw: c.color[i] ?? null };
}
