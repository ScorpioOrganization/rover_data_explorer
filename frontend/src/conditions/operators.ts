// Operators a condition may use on a field, and the checks the client can make before the server
// evaluates a condition. Only what the server accepts is offered (rde-query conditions.rs, M2.4).
import type { CondOp } from "../model/generated/CondOp";
import type { Condition } from "../model/generated/Condition";
import type { FieldInfo } from "../model/generated/FieldInfo";
import { entryOf, isTime } from "../model/fieldRef";
import type { SchemaContext } from "../model/schemaContext";

const NUMBER_OPS: CondOp[] = ["==", "!=", "<", "<=", ">", ">=", "changed"];
const LABEL_OPS: CondOp[] = ["==", "!=", "in", "changed"];
const BOOL_OPS: CondOp[] = ["==", "!=", "changed"];
/** @time: seconds since the session start; it does not change. */
const TIME_OPS: CondOp[] = [">=", "<"];

/**
 * The operators offered for a field (`null` is the built-in Time): numbers compare, enums and
 * text also take `in`, bools only equality; every topic field takes `changed`. A whole list is
 * not compared (none).
 */
export function operatorsFor(info: FieldInfo | null): CondOp[] {
  if (info === null) return TIME_OPS;
  switch (info.ty) {
    case "float":
    case "int":
    case "uint":
      return NUMBER_OPS;
    case "enum":
    case "text":
      return LABEL_OPS;
    case "bool":
      return BOOL_OPS;
    case "float_list":
    case "int_list":
    case "text_list":
      return [];
  }
}

/** The labels of an enum field, in value order. */
export function enumLabels(info: FieldInfo | null | undefined): string[] {
  return (info?.enum_labels ?? []).map(([, label]) => label);
}

/**
 * The error code (`errors.<code>`) the server would give `c` in this session, as far as the
 * schema tells: an unknown topic or field, an enum label the field does not have, an operator the
 * field does not take. Null when nothing is wrong; area conditions are not checked.
 */
export function conditionProblem(c: Condition, ctx: SchemaContext): string | null {
  if (c.expr.type !== "compare") return null;
  const { field, op, value } = c.expr;
  let info: FieldInfo | null = null;
  if (!isTime(field)) {
    const entry = entryOf(field);
    if (entry === null || ctx.topic(entry) === undefined) return "unknown_entry";
    const found = ctx.field(field);
    if (found === undefined) return "unknown_field";
    info = found;
  }
  if (!operatorsFor(info).includes(op)) return "bad_value";
  if (info?.ty === "enum" && op !== "changed") {
    const labels = enumLabels(info);
    const values = Array.isArray(value) ? value : [value];
    if (values.some((v) => typeof v === "string" && !labels.includes(v))) {
      return "unknown_enum_label";
    }
  }
  return null;
}
