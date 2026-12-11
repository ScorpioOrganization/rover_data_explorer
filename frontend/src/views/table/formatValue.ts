// Text of table cells: values as the recorder wrote them (docs/data-formats.md "Value encoding").
import type { FieldInfo } from "../../model/generated/FieldInfo";
import { listItems } from "./columnFilter";

/** A list cell shows at most this many elements, then "...". */
export const LIST_CELL_ITEMS = 8;

/** Formats whose recorder wrote floats with std::to_string (6 decimals); later ones use shortest. */
const SIX_DECIMALS = new Set(["rdm-yaml-v1", "rdm-yaml-v2", "rdm-yaml-v3"]);

/**
 * A float as the recorder of `format` wrote it: 6 decimals for rdm-yaml-v1 to v3, else the
 * shortest round trip text with ".0" on an integral value (as format v4). Non finite values as
 * nan, inf, -inf.
 */
export function formatFloat(x: number, format: string): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  if (SIX_DECIMALS.has(format)) return x.toFixed(6);
  const text = String(x);
  return /[.e]/.test(text) ? text : `${text}.0`;
}

/** An enum value: "LABEL (n)", the number alone when it has no label. */
export function formatEnum(n: number, labels: [number, string][] | null | undefined): string {
  const label = labels?.find(([v]) => v === n)?.[1];
  return label === undefined ? String(n) : `${label} (${n})`;
}

/** A scalar of a known column type, or by its JS type without one. */
function scalar(
  v: unknown,
  ty: FieldInfo["ty"] | undefined,
  info: FieldInfo | undefined,
  format: string,
): string {
  if (v === null || v === undefined) return "";
  // Int64 and UInt64 columns (enums are Int64 too) arrive as bigint from apache-arrow
  if (typeof v === "bigint")
    return ty === "enum" ? formatEnum(Number(v), info?.enum_labels) : String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (ty === "float") return formatFloat(v, format);
    if (ty === "enum") return formatEnum(v, info?.enum_labels);
    if (ty === undefined && !Number.isInteger(v)) return formatFloat(v, format);
    return String(v);
  }
  return String(v);
}

function elementType(ty: FieldInfo["ty"] | undefined): FieldInfo["ty"] | undefined {
  switch (ty) {
    case "float_list":
      return "float";
    case "int_list":
      return "int";
    case "text_list":
      return "text";
    default:
      return undefined;
  }
}

/**
 * The text of a table cell: enums as "HALT (2)", floats by the rule of formatFloat for the topic's
 * `format` (TopicInfo.format), lists as "[1, 2, 3]" cut after LIST_CELL_ITEMS elements (text
 * items in double quotes), null as "". Without `info` a non integral number is a float.
 */
export function formatCell(v: unknown, info: FieldInfo | undefined, format: string): string {
  if (v === null || v === undefined) return "";
  const items = typeof v === "string" ? null : listItems(v);
  if (items !== null) {
    const ty = elementType(info?.ty);
    const shown = items
      .slice(0, LIST_CELL_ITEMS)
      .map((x) =>
        typeof x === "string"
          ? JSON.stringify(x)
          : x === null
            ? "null"
            : scalar(x, ty, info, format),
      );
    if (items.length > LIST_CELL_ITEMS) shown.push("...");
    return `[${shown.join(", ")}]`;
  }
  return scalar(v, info?.ty, info, format);
}
