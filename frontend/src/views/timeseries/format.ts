// Text of the values of a time series (axis ticks and the tooltip).
import type { Encoding } from "../../model/generated/Encoding";
import type { Encodings } from "../../model/generated/Encodings";
import type { SchemaContext } from "../../model/schemaContext";
import { isPlainNumber } from "../common2d/values";

/** A number with at most 6 significant digits, without trailing zeros. */
export function formatNumber(v: number): string {
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toPrecision(6)));
}

/**
 * The text of a value of `field`: the enum label of an enum value, the number otherwise, with the
 * field's unit. `boolText` gives the text of a Bool value.
 */
export function formatValue(
  v: number,
  field: string,
  ctx: SchemaContext,
  boolText: (b: boolean) => string,
): string {
  const info = ctx.field(field);
  if (info?.ty === "bool") return boolText(v !== 0);
  if (info?.ty === "enum") {
    const label = info.enum_labels?.find(([n]) => n === v)?.[1];
    return label === undefined ? formatNumber(v) : `${label} (${formatNumber(v)})`;
  }
  const unit = info?.unit;
  return unit ? `${formatNumber(v)} ${unit}` : formatNumber(v);
}

/**
 * Whether the values of a Y or Tooltip field are plain numbers without its unit and labels, such as
 * counts. Only a series with time bins has aggregates (the mean unless the field says another).
 */
export function isPlainSeries(
  encoding: Encoding | undefined,
  encodings: Encodings,
  ctx: SchemaContext,
): boolean {
  if (!encoding || !encodings.x?.bin) return false;
  return isPlainNumber(encoding.field, encoding.aggregate ?? "mean", ctx);
}
