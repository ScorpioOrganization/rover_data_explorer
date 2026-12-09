// Lookups into the schema of the open session.
import type { ColumnType } from "./generated/ColumnType";
import type { FieldInfo } from "./generated/FieldInfo";
import type { SessionSchema } from "./generated/SessionSchema";
import type { TopicInfo } from "./generated/TopicInfo";

export interface SchemaContext {
  schema: SessionSchema;
  topic(entry: string): TopicInfo | undefined;
  /**
   * Fields of main and child tables by FieldRef; undefined for @time and unknown fields. A list
   * element `x[i]` (x a list field) is the info of the list with `field` the element ref and `ty`
   * the element type, as the server resolves it (float_list -> float, int_list -> int,
   * text_list -> text).
   */
  field(ref: string): FieldInfo | undefined;
  /**
   * How long a sample holds, in seconds: `timing.hold_s` of a periodic topic; null for an on
   * change topic (holds until its next sample, unbounded) and for an unknown entry. Decided by
   * the timing class only: for on change topics M1 stores (end - first) / 1e9 in hold_s.
   */
  holdS(entry: string): number | null;
  startNs: number;
  endNs: number;
}

/** The element type of a list column type; null for any other type. */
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

/** Matches a list element ref "<list>[i]" (one index, at the end); group 1 is the list ref. */
const ELEMENT = /^(.*[^\]])\[\d+\]$/;

/**
 * The field a gesture adds (double click or Enter in the data tree, a drop on a view or a shelf):
 * a list of numbers becomes its first element `x[0]`, since a view draws one number per record
 * and the server refuses a list without an index (R-M2-29); any other field stays as it is.
 */
export function listElementRef(field: string, ctx: SchemaContext): string {
  const ty = ctx.field(field)?.ty;
  return ty === "float_list" || ty === "int_list" ? `${field}[0]` : field;
}

export function makeSchemaContext(schema: SessionSchema): SchemaContext {
  const topics = new Map<string, TopicInfo>();
  const fields = new Map<string, FieldInfo>();
  for (const t of schema.topics) {
    topics.set(t.entry, t);
    for (const f of t.fields) fields.set(f.field, f);
    for (const child of t.children) for (const f of child.fields) fields.set(f.field, f);
  }
  return {
    schema,
    topic: (entry) => topics.get(entry),
    field(ref) {
      const direct = fields.get(ref);
      if (direct) return direct;
      const list = ELEMENT.exec(ref)?.[1];
      const info = list === undefined ? undefined : fields.get(list);
      const ty = info ? elementType(info.ty) : null;
      return info && ty ? { ...info, field: ref, ty } : undefined;
    },
    holdS(entry) {
      const t = topics.get(entry);
      return t && t.timing.class.type === "periodic" ? t.timing.hold_s : null;
    },
    startNs: schema.start_ns,
    endNs: schema.end_ns,
  };
}
