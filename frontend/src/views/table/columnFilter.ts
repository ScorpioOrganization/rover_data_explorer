// The per column filters of the table view. Grammar (the text is trimmed; empty = no filter):
//   <-80  <=3  >0.5  >=10  =2  !=0   numeric comparison (int, uint, float, enum by number)
//   1..5                            inclusive range
//   HALT on an enum column          label equals, case insensitive (also after = and !=, and
//                                   as a bound of a comparison); a number compares the integer
//   anything else on a text column  case insensitive substring
//   true / false                    bool
// A list column keeps a row when any element passes the filter of the element type.
import { i18nKey } from "../../i18n/keys";
import type { ColumnType } from "../../model/generated/ColumnType";

type Pred = (v: unknown) => boolean;

/** Error i18n keys of parseColumnFilter. */
export const FILTER_ERRORS = {
  notNumber: i18nKey.t("table.filter.notNumber"),
  unknownLabel: i18nKey.t("table.filter.unknownLabel"),
  notBool: i18nKey.t("table.filter.notBool"),
};

const OPS = ["<=", ">=", "!=", "<", ">", "="] as const;
type Op = (typeof OPS)[number];

/** A cell value as a number: numbers and bigints (Int64 and UInt64 columns); else null. */
function asNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isNaN(v) ? null : v;
  if (typeof v === "bigint") return Number(v);
  return null;
}

/** The elements of a list cell: an array or an iterable such as an Arrow vector; else null. */
export function listItems(v: unknown): unknown[] | null {
  if (Array.isArray(v)) return v;
  if (v !== null && typeof v === "object" && Symbol.iterator in v) {
    return [...(v as Iterable<unknown>)];
  }
  return null;
}

function compare(op: Op, a: number, b: number): boolean {
  switch (op) {
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "=":
      return a === b;
    case "!=":
      return a !== b;
  }
}

/** A number of the filter text: a decimal number, or on an enum column a label (any case). */
function operand(text: string, labels: [number, string][] | undefined): number | string {
  const t = text.trim();
  if (t !== "" && Number.isFinite(Number(t))) return Number(t);
  if (labels) {
    const hit = labels.find(([, label]) => label.toLowerCase() === t.toLowerCase());
    if (hit) return hit[0];
    return FILTER_ERRORS.unknownLabel;
  }
  return FILTER_ERRORS.notNumber;
}

function numeric(text: string, labels: [number, string][] | undefined): Pred | { error: string } {
  const range = text.indexOf("..");
  if (range > 0) {
    const lo = operand(text.slice(0, range), labels);
    const hi = operand(text.slice(range + 2), labels);
    if (typeof lo === "string") return { error: lo };
    if (typeof hi === "string") return { error: hi };
    return (v) => {
      const n = asNumber(v);
      return n !== null && n >= lo && n <= hi;
    };
  }
  const op = OPS.find((o) => text.startsWith(o));
  const value = operand(op ? text.slice(op.length) : text, labels);
  if (typeof value === "string") return { error: value };
  return (v) => {
    const n = asNumber(v);
    return n !== null && compare(op ?? "=", n, value);
  };
}

function elementType(ty: ColumnType): ColumnType | null {
  switch (ty) {
    case "float_list":
      return "float";
    case "int_list":
      return "int";
    case "text_list":
      return "text";
    default:
      return null;
  }
}

/**
 * The predicate of a column filter `text` for a column of type `ty` (enum labels in `labels`),
 * or the i18n key of why the text is no filter for that column (FILTER_ERRORS).
 */
export function parseColumnFilter(
  text: string,
  ty: ColumnType,
  labels?: [number, string][],
): ((v: unknown) => boolean) | { error: string } {
  const t = text.trim();
  if (t === "") return () => true;
  const element = elementType(ty);
  if (element !== null) {
    const inner = parseColumnFilter(t, element);
    if (typeof inner !== "function") return inner;
    return (v) => listItems(v)?.some(inner) ?? false;
  }
  switch (ty) {
    case "text": {
      const needle = t.toLowerCase();
      return (v) => typeof v === "string" && v.toLowerCase().includes(needle);
    }
    case "bool": {
      const want = t.toLowerCase();
      if (want !== "true" && want !== "false") return { error: FILTER_ERRORS.notBool };
      return (v) => typeof v === "boolean" && v === (want === "true");
    }
    case "enum":
      return numeric(t, labels ?? []);
    default:
      return numeric(t, undefined);
  }
}
