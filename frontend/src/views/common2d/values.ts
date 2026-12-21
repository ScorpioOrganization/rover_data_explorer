// Small helpers for the text of values.
import i18n from "../../i18n";
import type { Aggregate } from "../../model/generated/Aggregate";
import type { SchemaContext } from "../../model/schemaContext";

export const boolText = (b: boolean) =>
  b ? i18n.t("timeseries.tooltip.true") : i18n.t("timeseries.tooltip.false");

/** Whether the values of `field` are states: enum codes, or a bool as 0 and 1. */
export function isState(field: string, ctx: SchemaContext): boolean {
  const ty = ctx.field(field)?.ty;
  return ty === "enum" || ty === "bool";
}

/**
 * Whether an aggregate of the values of `field` is a plain number instead of a value of the field: a
 * count, and the mean, median or sum of states.
 */
export function isPlainNumber(field: string, aggregate: Aggregate, ctx: SchemaContext): boolean {
  return (
    aggregate === "count" || (isState(field, ctx) && ["mean", "median", "sum"].includes(aggregate))
  );
}

/** The unit of an axis field, "" without one. */
export function unitOf(field: string | undefined, ctx: SchemaContext): string {
  return (field !== undefined && ctx.field(field)?.unit) || "";
}
