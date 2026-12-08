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

/** Every operator; the server takes all of them on number, enum and text fields. */
const ALL_OPS: CondOp[] = ["==", "!=", "<", "<=", ">", ">=", "in", "changed"];

/**
 * The operators the server accepts on a field (`null` is Time), as rde-query conditions.rs
 * evaluates them: a list field takes none, a bool field no ordering, Time everything but
 * `changed`. Wider than operatorsFor, which is what the form offers; a condition from an
 * imported or hand written workspace may use any of these.
 */
export function acceptedOperators(info: FieldInfo | null): CondOp[] {
  if (info === null) return ALL_OPS.filter((op) => op !== "changed");
  switch (info.ty) {
    case "float_list":
    case "int_list":
    case "text_list":
      return [];
    case "bool":
      return ["==", "!=", "in", "changed"];
    default:
      return ALL_OPS;
  }
}

/** Whether `s` seconds is a valid `changed` mark: finite and at least 1 ns after rounding. */
export function markSecondsOk(s: number): boolean {
  return Number.isFinite(s) && Math.round(s * 1e9) >= 1;
}

/** The labels of an enum field, in value order. */
export function enumLabels(info: FieldInfo | null | undefined): string[] {
  return (info?.enum_labels ?? []).map(([, label]) => label);
}

/** The label of enum value `n`, or the number as text when the field has no such value. */
export function enumLabelOf(info: FieldInfo | null | undefined, n: number): string {
  return info?.enum_labels?.find(([v]) => v === n)?.[1] ?? String(n);
}

/** The error code of one target value for a field of `info` (null: Time), null when it fits. */
function valueProblem(v: unknown, info: FieldInfo | null): string | null {
  const isNumber = typeof v === "number" && Number.isFinite(v);
  if (info === null) return isNumber ? null : "bad_value";
  switch (info.ty) {
    case "enum":
      if (typeof v === "string") return enumLabels(info).includes(v) ? null : "unknown_enum_label";
      return isNumber && Number.isInteger(v) ? null : "bad_value";
    case "float":
    case "int":
    case "uint":
      return isNumber ? null : "bad_value";
    case "bool":
      return typeof v === "boolean" ? null : "bad_value";
    case "text":
      return typeof v === "string" ? null : "bad_value";
    default:
      return "bad_value";
  }
}

/**
 * The error code (`errors.<code>`) the server would give `c` in this session, as far as the
 * schema tells, mirroring rde-query conditions.rs: an unknown topic or field, an operator the
 * field does not take (acceptedOperators), a value of the wrong type or an enum label the field
 * does not have, a `changed` mark below 1 ns, a negative minimum duration. Null when nothing is
 * wrong; area conditions are not checked.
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
  if (!acceptedOperators(info).includes(op)) return "bad_value";
  let problem: string | null = null;
  if (op === "changed") {
    const ok = value === null || (typeof value === "number" && markSecondsOk(value));
    problem = ok ? null : "bad_value";
  } else if (op === "in") {
    if (!Array.isArray(value)) return "bad_value";
    for (const item of value) {
      problem = valueProblem(item, info);
      if (problem !== null) break;
    }
  } else {
    problem = Array.isArray(value) ? "bad_value" : valueProblem(value, info);
  }
  if (problem !== null) return problem;
  const min = c.min_duration_s;
  if (min !== null && !(Number.isFinite(min) && min >= 0)) return "bad_value";
  return null;
}
