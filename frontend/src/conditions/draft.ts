// The inputs of the condition form as typed, and the Condition they make.
import { i18nKey } from "../i18n/keys";
import type { CondExpr } from "../model/generated/CondExpr";
import type { CondMode } from "../model/generated/CondMode";
import type { CondOp } from "../model/generated/CondOp";
import type { Condition } from "../model/generated/Condition";
import type { FieldInfo } from "../model/generated/FieldInfo";
import { isTime } from "../model/fieldRef";
import type { SchemaContext } from "../model/schemaContext";
import {
  conditionProblem,
  enumLabelOf,
  enumLabels,
  markSecondsOk,
  operatorsFor,
} from "./operators";

/** Seconds a `changed` condition marks after each change unless the user says otherwise. */
export const DEFAULT_MARK_S = 1;

/** The inputs of the form, as typed. */
export interface Draft {
  field: string | null;
  op: CondOp;
  /** Enum ==, != and bool: the chosen label or "true" / "false". */
  choice: string;
  /** Enum in: the checked labels. */
  labels: string[];
  /** Number, Time and text ==, !=: the typed value. */
  text: string;
  /** Text in: one value per line. */
  lines: string;
  /** changed: seconds to mark. */
  mark: string;
  minDuration: string;
  mode: CondMode;
}

/** What is wrong: a catalog key and the input it belongs to. */
export interface DraftError {
  key: string;
  target: "field" | "value" | "minDuration";
}

type Scalar = number | string | boolean | null;
type CompareValue = Extract<CondExpr, { type: "compare" }>["value"];

/** The field of `field`: null for Time, undefined for no field or one this session lacks. */
export function fieldInfoOf(
  field: string | null,
  lookup: (ref: string) => FieldInfo | undefined,
): FieldInfo | null | undefined {
  if (field === null) return undefined;
  return isTime(field) ? null : lookup(field);
}

/** The label of an enum value given as a label or a number. */
function labelOf(v: Scalar, info: FieldInfo | null | undefined): string {
  if (typeof v === "number") return enumLabelOf(info, v);
  return v === null ? "" : String(v);
}

/** Inputs that hold nothing yet for a field of `info`. */
export function freshValues(info: FieldInfo | null | undefined) {
  return {
    choice: info?.ty === "bool" ? "true" : (enumLabels(info)[0] ?? ""),
    labels: [] as string[],
    text: "",
    lines: "",
  };
}

/**
 * The inputs for `initial`. An operator the form does not offer for the field (an imported
 * condition may use any the server takes) becomes the first offered one, with empty values.
 */
export function initialDraft(
  initial: Partial<Condition> | undefined,
  lookup: (ref: string) => FieldInfo | undefined,
): Draft {
  const expr = initial?.expr?.type === "compare" ? initial.expr : undefined;
  const field = expr?.field ?? null;
  const info = fieldInfoOf(field, lookup);
  const ops = info === undefined ? null : operatorsFor(info);
  // a field this session lacks keeps its operator: there is nothing to offer instead
  const offered = expr !== undefined && (ops === null || ops.includes(expr.op));
  const draft: Draft = {
    field,
    op: offered ? expr.op : (ops?.[0] ?? "=="),
    ...freshValues(info),
    mark: String(DEFAULT_MARK_S),
    minDuration:
      initial?.min_duration_s === null || initial?.min_duration_s === undefined
        ? ""
        : String(initial.min_duration_s),
    mode: initial?.mode ?? "highlight",
  };
  if (!expr || !offered) return draft;
  const value = expr.value;
  if (draft.op === "changed") {
    if (typeof value === "number") draft.mark = String(value);
  } else if (Array.isArray(value)) {
    const items = value.map((v) => labelOf(v, info));
    if (info?.ty === "enum") draft.labels = items;
    else draft.lines = items.join("\n");
  } else if (info?.ty === "enum" || info?.ty === "bool") {
    if (value !== null) draft.choice = labelOf(value, info);
  } else if (value !== null) {
    draft.text = String(value);
  }
  return draft;
}

/** A finite number from typed text, else null. */
export function parseNumber(s: string): number | null {
  if (s.trim() === "") return null;
  const n = Number(s.trim());
  return Number.isFinite(n) ? n : null;
}

const valueError = (key: string): { error: DraftError } => ({ error: { key, target: "value" } });

/** The value of the expression for a field of `info` (null: Time). */
function buildValue(
  d: Draft,
  info: FieldInfo | null,
): { value: CompareValue } | { error: DraftError } {
  if (d.op === "changed") {
    // empty: null, which the server reads as 1 s
    if (d.mark.trim() === "") return { value: null };
    const s = parseNumber(d.mark);
    return s !== null && s > 0 && markSecondsOk(s)
      ? { value: s }
      : valueError(i18nKey.t("conditions.form.notPositive"));
  }
  if (info === null || info.ty === "float" || info.ty === "int" || info.ty === "uint") {
    const n = parseNumber(d.text);
    return n === null ? valueError(i18nKey.t("conditions.form.notNumber")) : { value: n };
  }
  if (info.ty === "bool") return { value: d.choice === "true" };
  if (info.ty === "enum") {
    if (d.op === "in") {
      // in the order of the enum, the labels the field does not know last
      const known = enumLabels(info);
      const labels = [
        ...known.filter((l) => d.labels.includes(l)),
        ...d.labels.filter((l) => !known.includes(l)),
      ];
      return labels.length > 0
        ? { value: labels }
        : valueError(i18nKey.t("conditions.form.needLabel"));
    }
    return d.choice !== ""
      ? { value: d.choice }
      : valueError(i18nKey.t("conditions.form.needLabel"));
  }
  // text
  if (d.op === "in") {
    const lines = d.lines.split("\n").filter((l) => l !== "");
    return lines.length > 0 ? { value: lines } : valueError(i18nKey.t("conditions.form.needLabel"));
  }
  return { value: d.text };
}

/** The error of a server code found by conditionProblem: field codes on the field. */
export function problemError(code: string): DraftError {
  const target = code === "unknown_entry" || code === "unknown_field" ? "field" : "value";
  return { key: `errors.${code}`, target };
}

/**
 * The condition the inputs make, keeping `keep.id` and `keep.enabled`, or what is wrong: no
 * field, a value that does not parse, a negative minimum duration, or anything conditionProblem
 * finds (a field this session lacks, an enum label the field does not have).
 */
export function buildCondition(
  d: Draft,
  ctx: SchemaContext | null,
  keep: { id: string; enabled: boolean },
): { condition: Condition } | { error: DraftError } {
  if (d.field === null) {
    return { error: { key: i18nKey.t("conditions.form.needField"), target: "field" } };
  }
  const info = fieldInfoOf(d.field, (ref) => ctx?.field(ref));
  if (info === undefined && ctx === null) {
    return { error: { key: i18nKey.t("conditions.form.needField"), target: "field" } };
  }
  let value: CompareValue = null;
  if (info !== undefined) {
    const built = buildValue(d, info);
    if ("error" in built) return built;
    value = built.value;
  }
  let minDuration: number | null = null;
  if (d.minDuration.trim() !== "") {
    minDuration = parseNumber(d.minDuration);
    if (minDuration === null || minDuration < 0) {
      return {
        error: { key: i18nKey.t("conditions.form.notNonNegative"), target: "minDuration" },
      };
    }
  }
  const condition: Condition = {
    id: keep.id,
    expr: { type: "compare", field: d.field, op: d.op, value },
    min_duration_s: minDuration,
    mode: d.mode,
    enabled: keep.enabled,
  };
  const code = ctx ? conditionProblem(condition, ctx) : null;
  if (code !== null) return { error: problemError(code) };
  return { condition };
}
