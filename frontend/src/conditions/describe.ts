// One line of text for a condition, as its chip shows it.
import i18n from "../i18n";
import { i18nKey } from "../i18n/keys";
import type { CondMode } from "../model/generated/CondMode";
import type { CondOp } from "../model/generated/CondOp";
import type { Condition } from "../model/generated/Condition";
import type { FieldInfo } from "../model/generated/FieldInfo";
import { isTime } from "../model/fieldRef";
import type { SchemaContext } from "../model/schemaContext";
import { enumLabelOf } from "./operators";

/** Catalog key of each operator. */
export const OP_KEYS: Record<CondOp, string> = {
  "==": i18nKey.t("conditions.op.eq"),
  "!=": i18nKey.t("conditions.op.ne"),
  "<": i18nKey.t("conditions.op.lt"),
  "<=": i18nKey.t("conditions.op.le"),
  ">": i18nKey.t("conditions.op.gt"),
  ">=": i18nKey.t("conditions.op.ge"),
  in: i18nKey.t("conditions.op.in"),
  changed: i18nKey.t("conditions.op.changed"),
};

/** Catalog key of each mode. */
export const MODE_KEYS: Record<CondMode, string> = {
  highlight: i18nKey.t("conditions.mode.highlight"),
  only: i18nKey.t("conditions.mode.only"),
  exclude: i18nKey.t("conditions.mode.exclude"),
};

/** The modes in the order the selects list them. */
export const MODES: readonly CondMode[] = ["highlight", "only", "exclude"];

/** The text of an operator. */
export function opText(op: CondOp): string {
  return i18n.t(OP_KEYS[op]);
}

type Scalar = number | string | boolean | null;

/** One value: an enum number by its label, text in quotes, a number with the unit. */
function valueText(v: Scalar, info: FieldInfo | null | undefined, time: boolean): string {
  if (v === null) return i18n.t("conditions.describe.null");
  if (info?.ty === "enum") {
    if (typeof v === "string") return v;
    if (typeof v === "number") return enumLabelOf(info, v);
  }
  if (typeof v === "string") return `"${v}"`;
  if (typeof v === "number") {
    const unit = time ? i18n.t("conditions.unitSeconds") : info?.unit;
    return unit ? `${v} ${unit}` : String(v);
  }
  return String(v);
}

/**
 * "autonomy_manager_state.state == HALT for at least 5 s": the field (Time by name), the
 * operator, the value with its unit, and the minimum duration when set.
 */
export function describeCondition(c: Condition, ctx: SchemaContext | null): string {
  let text: string;
  const e = c.expr;
  if (e.type === "in_area") {
    // the bounds come from a drag on a map: more than centimetres says nothing
    const cm = (v: number) => Number(v.toFixed(2));
    text = i18n.t("conditions.describe.inArea", {
      x0: cm(e.x0),
      x1: cm(e.x1),
      y0: cm(e.y0),
      y1: cm(e.y1),
    });
  } else {
    const time = isTime(e.field);
    const info = time ? null : ctx?.field(e.field);
    const field = time ? i18n.t("conditions.time") : e.field;
    if (e.op === "changed") {
      const seconds = typeof e.value === "number" ? e.value : 1;
      text = i18n.t("conditions.describe.changed", { field, seconds });
    } else {
      const values = Array.isArray(e.value) ? e.value : [e.value];
      const value = values.map((v) => valueText(v, info, time)).join(", ");
      text = i18n.t("conditions.describe.compare", { field, op: opText(e.op), value });
    }
  }
  if (c.min_duration_s !== null) {
    text = i18n.t("conditions.describe.minDuration", { text, seconds: c.min_duration_s });
  }
  return text;
}
