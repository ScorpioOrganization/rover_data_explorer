// Field references: "<entry>.<path>", "[i]" for a list element, "[]" for a child table field,
// "@time" for the built-in Time. Same grammar as rde_model::FieldRef (docs/api.md).

/** The FieldRef of the built-in Time. */
export const TIME_FIELD = "@time";

/** One step of a field path. */
export type PathSeg = { field: string } | { index: number } | { each: true };

/** Parses a FieldRef; throws an Error on text that is not one (as FieldRef::parse). */
export function parseFieldRef(s: string): { entry: string; path: PathSeg[] } {
  const bad = (reason: string) => new Error(`bad field reference "${s}": ${reason}`);
  if (s === TIME_FIELD) return { entry: TIME_FIELD, path: [] };
  const dot = s.indexOf(".");
  if (dot < 0) throw bad(s === "" ? "empty reference" : "an entry alone is not a field");
  const entry = s.slice(0, dot);
  if (entry === "") throw bad("empty entry");
  const path: PathSeg[] = [];
  for (const segment of s.slice(dot + 1).split(".")) {
    if (segment === "") throw bad("empty path segment");
    const open = segment.indexOf("[");
    const name = open < 0 ? segment : segment.slice(0, open);
    if (name === "") throw bad("segment without a field name");
    if (name.includes("]")) throw bad("unexpected ']'");
    path.push({ field: name });
    if (open < 0) continue;
    const suffix = segment.slice(open);
    if (!suffix.endsWith("]")) throw bad("unterminated or misplaced '['");
    const inner = suffix.slice(1, -1);
    if (inner === "") path.push({ each: true });
    else if (/^\d+$/.test(inner)) path.push({ index: Number(inner) });
    else throw bad("index is not a number");
  }
  return { entry, path };
}

/** The text of a parsed FieldRef; parseFieldRef(formatFieldRef(r)) gives r back. */
export function formatFieldRef(r: { entry: string; path: PathSeg[] }): string {
  let out = r.entry;
  for (const seg of r.path) {
    if ("field" in seg) out += `.${seg.field}`;
    else if ("index" in seg) out += `[${seg.index}]`;
    else out += "[]";
  }
  return out;
}

/** True for the built-in Time. */
export function isTime(s: string): boolean {
  return s === TIME_FIELD;
}

/** The entry of a FieldRef (the text up to the first "."); null for @time and empty text. */
export function entryOf(s: string): string | null {
  if (isTime(s)) return null;
  const dot = s.indexOf(".");
  const entry = dot < 0 ? s : s.slice(0, dot);
  return entry === "" ? null : entry;
}

/** True for a field of a child table (a message array element field, "[]" in the path). */
export function isChildField(s: string): boolean {
  return s.includes("[]");
}
