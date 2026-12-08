// Text of the values of a time series (axis ticks and the tooltip).
import type { SchemaContext } from "../../model/schemaContext";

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
