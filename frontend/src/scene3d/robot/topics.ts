// The topics that say where the robot is and how its joints stand.
import type { SchemaContext } from "../../model/schemaContext";
import { positionTopics } from "../../views/map2d/defaults";

/** Added to the end of the session: the window of the poses is half open and times are doubles. */
export const AFTER_END_NS = 1024;

/** The pose topic of the robot; a goal is a position too, but not one of the robot. */
export const poseEntry = (ctx: SchemaContext): string | undefined =>
  positionTopics(ctx).find((e) => !e.includes("goal"));

/** The topic with the joint states, joint_states first. */
export function jointEntry(ctx: SchemaContext): string | undefined {
  const entries = ctx.schema.topics
    .filter((t) => t.fields.some((f) => f.role === "joint_state" && f.ty === "text_list"))
    .map((t) => t.entry);
  return entries.includes("joint_states") ? "joint_states" : entries[0];
}
