import type { ConditionIntervals } from "../data/useConditionIntervals";
import type { Condition } from "../model/generated/Condition";
import type { SchemaContext } from "../model/schemaContext";
import { conditionProblem } from "./operators";

/**
 * The error each chip shows: what the schema shows to be wrong (unknown field, unknown enum
 * label, an operator the field does not take), also before or without a server answer; else the
 * server's error for this condition; else the error of the whole request. A disabled condition is
 * not sent, so it has only the first.
 */
export function chipError(
  c: Condition,
  ctx: SchemaContext | null,
  server: Pick<ConditionIntervals, "errors" | "error">,
): unknown {
  const code = ctx ? conditionProblem(c, ctx) : null;
  if (code !== null) return { code };
  return c.enabled ? (server.errors[c.id] ?? server.error) : null;
}
