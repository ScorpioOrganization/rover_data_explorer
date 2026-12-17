// Small helpers for the text of values.
import i18n from "../../i18n";
import type { SchemaContext } from "../../model/schemaContext";

export const boolText = (b: boolean) =>
  b ? i18n.t("timeseries.tooltip.true") : i18n.t("timeseries.tooltip.false");

/** Whether the values of `field` are states: enum codes, or a bool as 0 and 1. */
export function isState(field: string, ctx: SchemaContext): boolean {
  const ty = ctx.field(field)?.ty;
  return ty === "enum" || ty === "bool";
}

/** The unit of an axis field, "" without one. */
export function unitOf(field: string | undefined, ctx: SchemaContext): string {
  return (field !== undefined && ctx.field(field)?.unit) || "";
}
