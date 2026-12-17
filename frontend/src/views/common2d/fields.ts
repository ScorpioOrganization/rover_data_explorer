// Which fields the shelves of the 2D views take.
import { isTime } from "../../model/fieldRef";
import type { SchemaContext } from "../../model/schemaContext";

const NUMERIC = new Set(["float", "int", "uint"]);
const VALUE = new Set([...NUMERIC, "enum", "bool"]);
const CATEGORICAL = new Set(["text", "enum", "bool", "int", "uint"]);

/** A number field (not Time, not an enum). */
export const isNumeric = (field: string, ctx: SchemaContext) =>
  NUMERIC.has(ctx.field(field)?.ty ?? "");

/** A field with one number per record: a number, an enum code or a bool as 0 and 1. */
export const hasValue = (field: string, ctx: SchemaContext) =>
  VALUE.has(ctx.field(field)?.ty ?? "");

/** A field a split may use: one with few distinct values. */
export const isCategorical = (field: string, ctx: SchemaContext) =>
  !isTime(field) && CATEGORICAL.has(ctx.field(field)?.ty ?? "");
