// What a new map shows and which fields a map can draw.
import { keepAlignValid } from "../../builder/shelfLogic";
import { TIME_FIELD, entryOf } from "../../model/fieldRef";
import type { Encodings } from "../../model/generated/Encodings";
import type { FieldInfo } from "../../model/generated/FieldInfo";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";

const NUMERIC = new Set(["float", "int", "uint"]);

/** A number field (not Time, not an enum). */
export function isNumeric(field: string, ctx: SchemaContext): boolean {
  return NUMERIC.has(ctx.field(field)?.ty ?? "");
}

/** The position_x and position_y fields among `fields`; null when one is missing. */
export function positionOf(fields: FieldInfo[]): { x: string; y: string } | null {
  const x = fields.find((f) => f.role === "position_x")?.field;
  const y = fields.find((f) => f.role === "position_y")?.field;
  return x !== undefined && y !== undefined ? { x, y } : null;
}

/** The topic a new map draws unless the session lacks it. */
const PREFERRED = "robot_pose";

/**
 * The topics with a position in their main table, robot_pose first. The positions in the message
 * list of a nav_msgs/Path do not count: they are planned, the rover was not there.
 */
export function positionTopics(ctx: SchemaContext): string[] {
  return ctx.schema.topics
    .filter((t) => positionOf(t.fields) !== null)
    .map((t) => t.entry)
    .sort((a, b) => Number(b === PREFERRED) - Number(a === PREFERRED));
}

/**
 * The path of the first topic whose main table has a position (robot_pose first), coloured by
 * Time. A session without one gives a map without fields.
 */
export function defaults(ctx: SchemaContext): ViewSpec {
  const spec = emptyViewSpec("map2d");
  const [entry] = positionTopics(ctx);
  const p = positionOf((entry !== undefined && ctx.topic(entry)?.fields) || []);
  if (!p) return spec;
  const path = addFieldToSpec(addFieldToSpec(spec, p.x, "x"), p.y, "y");
  return keepAlignValid(addFieldToSpec(path, TIME_FIELD, "color"), ctx);
}

/** True when X and the first Y are number fields of one topic. */
export function accepts(enc: Encodings, ctx: SchemaContext): boolean {
  const x = enc.x?.field;
  const y = enc.y[0]?.field;
  if (x === undefined || y === undefined) return false;
  return isNumeric(x, ctx) && isNumeric(y, ctx) && entryOf(x) === entryOf(y);
}
