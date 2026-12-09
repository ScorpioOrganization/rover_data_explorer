// The free form style of a view of kind "table" (ViewSpec.style). Every key is optional; a
// missing key means its default. Unknown keys are kept as they are (another version may write
// them) and values of the wrong type read as missing.
import { entryOf, isTime } from "../../model/fieldRef";
import type { FieldInfo } from "../../model/generated/FieldInfo";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { defaultBaseEntry } from "../../model/viewSpec";

export interface TableStyle {
  /**
   * Only for a table without Y fields (every column of its topic): the data columns shown, in
   * this order (result column names, such as "pose.position.x"). Missing: every data column.
   * With Y fields the Y shelf is the column list and its order, and this key is ignored (it is
   * kept, so it applies again when Y is emptied). The time columns are always shown.
   */
  columns?: string[];
  /** The sort: a result column name (time columns included) and the direction. Missing: time order. */
  sort?: { column: string; desc: boolean };
  /** Column filter text per result column name (grammar of columnFilter.ts). Missing: no filter. */
  filters?: Record<string, string>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The style of a spec with only well typed keys (style null or missing reads as {}). */
export function readStyle(style: ViewSpec["style"] | null | undefined): TableStyle {
  const s: Record<string, unknown> = isRecord(style) ? style : {};
  const out: TableStyle = {};
  if (Array.isArray(s.columns)) {
    out.columns = s.columns.filter((x): x is string => typeof x === "string");
  }
  if (isRecord(s.sort) && typeof s.sort.column === "string" && typeof s.sort.desc === "boolean") {
    out.sort = { column: s.sort.column, desc: s.sort.desc };
  }
  if (isRecord(s.filters)) {
    const filters: Record<string, string> = {};
    for (const [column, text] of Object.entries(s.filters)) {
      if (typeof text === "string") filters[column] = text;
    }
    out.filters = filters;
  }
  return out;
}

/**
 * The spec with `patch` merged into its style (other keys kept); a key patched to undefined is
 * removed.
 */
export function withStyle(spec: ViewSpec, patch: Partial<TableStyle>): ViewSpec {
  const next: Record<string, unknown> = { ...(spec.style ?? {}), ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
  return { ...spec, style: next };
}

/** True when style.columns applies: the view has no Y field (other than Time). */
export function picksColumns(spec: ViewSpec): boolean {
  return !spec.encodings.y.some((y) => !isTime(y.field));
}

/** A data column of a table view: its result column name and the field it shows. */
export interface DataColumn {
  name: string;
  field: FieldInfo;
}

/** A list element ref "<list>[i]". */
const ELEMENT = /\[\d+\]$/;

/**
 * The topic a table shows: the entry of its first Y field; without Y fields the align base, else
 * the default base entry (as the server picks it). Null without fields.
 */
export function tableEntry(spec: ViewSpec, ctx: SchemaContext): string | null {
  for (const y of spec.encodings.y) {
    const entry = entryOf(y.field);
    if (entry !== null) return entry;
  }
  return spec.align?.base || defaultBaseEntry(spec, ctx.schema);
}

/**
 * The data columns the server sends for a table (rde-query table.rs): the Y fields in Y order
 * (Time and repeats left out), named by their Parquet column, a list element by its path after the
 * entry ("position[0]"); without Y fields every main field of the topic (tableEntry). Fields the
 * session does not have are left out.
 */
export function dataColumns(spec: ViewSpec, ctx: SchemaContext): DataColumn[] {
  const ys = spec.encodings.y.map((y) => y.field).filter((f) => !isTime(f));
  if (ys.length === 0) {
    const entry = tableEntry(spec, ctx);
    const topic = entry === null ? undefined : ctx.topic(entry);
    return (topic?.fields ?? []).map((f) => ({ name: f.column, field: f }));
  }
  const out: DataColumn[] = [];
  for (const ref of new Set(ys)) {
    const field = ctx.field(ref);
    if (!field) continue;
    const entry = entryOf(ref) ?? "";
    const name = ELEMENT.test(ref) ? ref.slice(entry.length + 1) : field.column;
    out.push({ name, field });
  }
  return out;
}
