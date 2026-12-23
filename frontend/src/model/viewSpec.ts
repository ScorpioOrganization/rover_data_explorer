// Helpers on ViewSpec. specFieldRefs, specEntries, encodingEntries and defaultBaseEntry follow the
// Rust methods of rde_model::ViewSpec (field_refs, entries, encoding_entries, default_base_entry).
import type { Encoding } from "./generated/Encoding";
import type { Encodings } from "./generated/Encodings";
import type { SessionSchema } from "./generated/SessionSchema";
import type { ViewKind } from "./generated/ViewKind";
import type { ViewSpec } from "./generated/ViewSpec";
import { entryOf, isTime } from "./fieldRef";
import { newId } from "./ids";

/** The shelves of the inspector; "filter" holds the view's conditions, not encodings. */
export type ShelfId = "x" | "y" | "color" | "size" | "split" | "filter" | "tooltip";

/** The ViewSpec version this build writes and reads. */
export const SPEC_VERSION = 1;

/** A view without fields: a new id, empty title, global time, no conditions. */
export function emptyViewSpec(kind: ViewKind = "timeseries"): ViewSpec {
  return {
    spec_version: SPEC_VERSION,
    id: newId(),
    kind,
    title: "",
    encodings: { x: null, y: [], color: null, size: null, split: null, tooltip: [] },
    align: null,
    filters: [],
    ignore_workspace_conditions: false,
    time: { scope: "global" },
    style: {},
  };
}

/** No field on any shelf: a view with them asks the server for nothing (useViewData). */
export const NO_ENCODINGS: Encodings = {
  x: null,
  y: [],
  color: null,
  size: null,
  split: null,
  tooltip: [],
};

/** The encodings in shelf order: x, y.., color, size, split, tooltip... */
function encodingFields(spec: ViewSpec): string[] {
  const e = spec.encodings;
  const all: (Encoding | null)[] = [e.x, ...e.y, e.color, e.size, e.split, ...e.tooltip];
  return all.filter((enc): enc is Encoding => enc !== null).map((enc) => enc.field);
}

/** Distinct entries in first seen order, @time excluded. */
function distinctEntries(fields: string[]): string[] {
  const out: string[] = [];
  for (const f of fields) {
    const entry = entryOf(f);
    if (entry !== null && !out.includes(entry)) out.push(entry);
  }
  return out;
}

/** x, y.., color, size, split, tooltip.., then filters (Compare field; InArea x, y); @time included. */
export function specFieldRefs(spec: ViewSpec): string[] {
  const filterFields = spec.filters.flatMap((c) =>
    c.expr.type === "compare" ? [c.expr.field] : [c.expr.x, c.expr.y],
  );
  return [...encodingFields(spec), ...filterFields];
}

/** Distinct entries of specFieldRefs in first seen order, @time excluded. */
export function specEntries(spec: ViewSpec): string[] {
  return distinctEntries(specFieldRefs(spec));
}

/** As specEntries, from the encodings only (filters ignored). */
export function encodingEntries(spec: ViewSpec): string[] {
  return distinctEntries(encodingFields(spec));
}

/**
 * color's entry; else the Y entry with the highest topic count (ties: first in Y order, entries
 * missing from the schema count 0); else x, size, split, tooltip; null without fields.
 */
export function defaultBaseEntry(
  spec: ViewSpec,
  schema: Pick<SessionSchema, "topics">,
): string | null {
  const e = spec.encodings;
  const color = e.color ? entryOf(e.color.field) : null;
  if (color !== null) return color;
  const count = (entry: string) => schema.topics.find((t) => t.entry === entry)?.count ?? 0;
  let best: { entry: string; n: number } | null = null;
  for (const y of e.y) {
    const entry = entryOf(y.field);
    if (entry === null) continue;
    const n = count(entry);
    if (best === null || n > best.n) best = { entry, n };
  }
  if (best !== null) return best.entry;
  for (const enc of [e.x, e.size, e.split, ...e.tooltip]) {
    const entry = enc ? entryOf(enc.field) : null;
    if (entry !== null) return entry;
  }
  return null;
}

/**
 * The spec with an align that still fits its fields: null when the encodings use one topic or
 * none (nothing pairs, and a base of another topic would re-time the fields silently); a base
 * whose topic has no field left becomes the default base (defaultBaseEntry; without a schema
 * every topic counts 0), method and tolerance are kept. A scene3d view keeps its align as it is:
 * there align.base names the voxel entry, which no encoding names.
 */
export function normalizeAlign(spec: ViewSpec, schema: SessionSchema | null): ViewSpec {
  const align = spec.align;
  if (align === null || spec.kind === "scene3d") return spec;
  const entries = encodingEntries(spec);
  if (entries.length <= 1) return { ...spec, align: null };
  if (entries.includes(align.base)) return spec;
  const base = defaultBaseEntry(spec, schema ?? { topics: [] });
  return { ...spec, align: base === null ? null : { ...align, base } };
}

/** True when the encodings use more than one topic (a time series then shows "own times"). */
export function needsAlign(spec: ViewSpec): boolean {
  return encodingEntries(spec).length > 1;
}

function encodingOf(field: string): Encoding {
  return { field, aggregate: null, bin: null, time_format: null, use_stamp: false };
}

/** The shelf addFieldToSpec takes without a shelf: @time to x when x is empty, else tooltip; y. */
export function defaultShelf(spec: ViewSpec, field: string): ShelfId {
  return isTime(field) ? (spec.encodings.x ? "tooltip" : "x") : "y";
}

/**
 * Adds a field to a shelf and returns the new spec (the input is not changed). Without a shelf:
 * @time goes to x when x is empty, else to tooltip; any other field to y. x, color, size and split
 * take one field (replaced); y and tooltip are lists (appended, a field already there is not added
 * again). "filter" holds conditions, so a field alone returns the spec unchanged (the inspector
 * opens the condition form for it).
 */
export function addFieldToSpec(spec: ViewSpec, field: string, shelf?: ShelfId): ViewSpec {
  const target: ShelfId = shelf ?? defaultShelf(spec, field);
  const e = spec.encodings;
  switch (target) {
    case "filter":
      return spec;
    case "y":
    case "tooltip": {
      const list = e[target];
      if (list.some((enc) => enc.field === field)) return spec;
      return { ...spec, encodings: { ...e, [target]: [...list, encodingOf(field)] } };
    }
    default:
      if (e[target]?.field === field) return spec;
      return { ...spec, encodings: { ...e, [target]: encodingOf(field) } };
  }
}

/**
 * Removes the item `index` of a shelf: an encoding of y or tooltip, the condition of filter; x,
 * color, size and split become empty (index ignored).
 */
export function removeFieldFromSpec(spec: ViewSpec, shelf: ShelfId, index: number): ViewSpec {
  const e = spec.encodings;
  switch (shelf) {
    case "filter":
      return { ...spec, filters: spec.filters.filter((_, i) => i !== index) };
    case "y":
    case "tooltip":
      return { ...spec, encodings: { ...e, [shelf]: e[shelf].filter((_, i) => i !== index) } };
    default:
      return { ...spec, encodings: { ...e, [shelf]: null } };
  }
}
