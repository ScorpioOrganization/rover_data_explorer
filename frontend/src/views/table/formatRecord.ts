// The raw record drawer text: a RecordTree as indented "key: value" lines, as the recorder wrote
// the message (docs/data-formats.md "Value encoding").
import type { FieldInfo } from "../../model/generated/FieldInfo";
import type { RecordTree } from "../../model/generated/RecordTree";
import type { TopicInfo } from "../../model/generated/TopicInfo";
import { formatFloat } from "./formatValue";

/** Indent of one nesting level. */
const INDENT = "  ";

/** The fields of a topic (main and child tables) by FieldRef. */
function fieldMap(topic: TopicInfo | undefined): Map<string, FieldInfo> {
  const out = new Map<string, FieldInfo>();
  if (!topic) return out;
  for (const f of topic.fields) out.set(f.field, f);
  for (const child of topic.children) for (const f of child.fields) out.set(f.field, f);
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function isFloat(ty: FieldInfo["ty"] | undefined): boolean {
  return ty === "float" || ty === "float_list";
}

/** A leaf value: strings in double quotes, floats by the format's rule. */
function leaf(v: unknown, ty: FieldInfo["ty"] | undefined, format: string): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") {
    // non finite floats come as "nan", "inf", "-inf"
    if (isFloat(ty) && ["nan", "inf", "-inf"].includes(v)) return v;
    return JSON.stringify(v);
  }
  if (typeof v === "number") {
    if (isFloat(ty) || (ty === undefined && !Number.isInteger(v))) return formatFloat(v, format);
    return String(v);
  }
  if (typeof v === "boolean") return v ? "true" : "false";
  return JSON.stringify(v);
}

/**
 * The lines of the record: one "key: value" line per field, nested messages as "key:" with their
 * fields indented by two more, arrays of messages as "- " items (the first field on the dash line,
 * the others aligned below it), lists of values on one line ("[1, 2]"), strings in double quotes
 * and floats as formatFloat for the record's format. `topic` gives the column types (JSON cannot
 * tell 1.0 from 1); without it a number is a float only when it is not integral.
 */
export function formatRecordTree(tree: RecordTree, topic?: TopicInfo): string[] {
  const fields = fieldMap(topic);
  const lines: string[] = [];
  const typeOf = (ref: string) => fields.get(ref)?.ty;

  const object = (obj: Record<string, unknown>, ref: string, indent: string, first?: string) => {
    let prefix = first ?? indent;
    for (const [key, value] of Object.entries(obj)) {
      field(key, value, `${ref}.${key}`, indent, prefix);
      prefix = indent;
    }
    if (Object.keys(obj).length === 0 && first !== undefined) lines.push(`${first}{}`);
  };

  const field = (key: string, value: unknown, ref: string, indent: string, prefix: string) => {
    if (isObject(value)) {
      lines.push(`${prefix}${key}:`);
      object(value, ref, indent + INDENT);
    } else if (Array.isArray(value) && value.some(isObject)) {
      lines.push(`${prefix}${key}:`);
      for (const item of value) {
        const dash = `${indent}${INDENT}- `;
        if (isObject(item)) object(item, `${ref}[]`, `${indent}${INDENT}${INDENT}`, dash);
        else lines.push(`${dash}${leaf(item, typeOf(`${ref}[]`), tree.format)}`);
      }
    } else if (Array.isArray(value)) {
      const ty = typeOf(ref);
      const items = value.map((x) => leaf(x, ty, tree.format));
      lines.push(`${prefix}${key}: [${items.join(", ")}]`);
    } else {
      lines.push(`${prefix}${key}: ${leaf(value, typeOf(ref), tree.format)}`);
    }
  };

  if (isObject(tree.value)) object(tree.value, tree.entry, "");
  else lines.push(leaf(tree.value, undefined, tree.format));
  return lines;
}
