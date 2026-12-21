// Lookups the inspector sections share: shelf names, the registered marks, the mark of a view and
// where the header stamp can be used.
import i18n from "../i18n";
import { i18nKey } from "../i18n/keys";
import { entryOf, isTime } from "../model/fieldRef";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { listElementRef, type SchemaContext } from "../model/schemaContext";
import {
  addFieldToSpec,
  defaultBaseEntry,
  defaultShelf,
  encodingEntries,
  normalizeAlign,
  type ShelfId,
} from "../model/viewSpec";
import { MARK_ORDER, allViewTypes, getViewType, markOf } from "../views/registry";
import type { MarkDef, ShelfDef, ViewType } from "../views/types";

/** The shelves in the order of the inspector; all of them are always shown. */
export const SHELF_ORDER: ShelfId[] = ["x", "y", "color", "size", "split", "filter", "tooltip"];

/** i18n keys of the shelf names. */
export const SHELF_NAME: Record<ShelfId, string> = {
  x: i18nKey.t("shelves.name.x"),
  y: i18nKey.t("shelves.name.y"),
  color: i18nKey.t("shelves.name.color"),
  size: i18nKey.t("shelves.name.size"),
  split: i18nKey.t("shelves.name.split"),
  filter: i18nKey.t("shelves.name.filter"),
  tooltip: i18nKey.t("shelves.name.tooltip"),
};

export interface RegisteredMark {
  mark: MarkDef;
  type: ViewType;
}

/** The marks of every registered type in MARK_ORDER (the first type of a mark id wins). */
export function registeredMarks(): RegisteredMark[] {
  const byId = new Map<string, RegisteredMark>();
  for (const type of allViewTypes()) {
    for (const mark of type.marks) {
      if (!byId.has(mark.id)) byId.set(mark.id, { mark, type });
    }
  }
  return MARK_ORDER.flatMap((id) => {
    const m = byId.get(id);
    return m ? [m] : [];
  });
}

/** The ShelfDef of `id` in the view's type; undefined when the mark does not use the shelf. */
export function shelfDef(spec: ViewSpec, id: ShelfId): ShelfDef | undefined {
  return getViewType(spec.kind)?.shelves.find((s) => s.id === id);
}

/** i18n key of the view's current mark (its type's label, else the kind, without a type). */
export function markLabel(spec: ViewSpec): string {
  const type = getViewType(spec.kind);
  const id = markOf(spec);
  return type?.marks.find((m) => m.id === id)?.label ?? type?.label ?? spec.kind;
}

/**
 * The base entry of a view that pairs values: align.base when it is one of the view's topics,
 * else the default (keepAlignValid writes the same on the next edit).
 */
export function baseEntry(spec: ViewSpec, ctx: SchemaContext): string | null {
  const base = spec.align?.base;
  if (base !== undefined && encodingEntries(spec).includes(base)) return base;
  return defaultBaseEntry(spec, ctx.schema);
}

function hasStamp(entry: string | null, ctx: SchemaContext): boolean {
  return entry !== null && ctx.topic(entry)?.has_stamp === true;
}

/**
 * True when a chip of `field` can switch to the header stamp: the view type reads stamps (not
 * ViewType.ignoresStamp) and the field's topic has stamps; for Time the base topic has them, and
 * in a time series (where Time switches every series) every Y topic has them.
 */
export function stampAvailable(field: string, spec: ViewSpec, ctx: SchemaContext): boolean {
  if (getViewType(spec.kind)?.ignoresStamp) return false;
  if (!isTime(field)) return hasStamp(entryOf(field), ctx);
  if (spec.kind === "timeseries") {
    const y = spec.encodings.y;
    return y.length > 0 && y.every((e) => hasStamp(entryOf(e.field), ctx));
  }
  return hasStamp(baseEntry(spec, ctx), ctx);
}

/**
 * The spec with an align that still fits its fields: null when the encodings use one topic or
 * none (nothing pairs, and a base of another topic would re-time the fields silently); a base
 * whose topic has no field left becomes the default base, method and tolerance are kept. The
 * rule is normalizeAlign of model/viewSpec, which a loaded workspace also goes through.
 */
export function keepAlignValid(spec: ViewSpec, ctx: SchemaContext): ViewSpec {
  return normalizeAlign(spec, ctx.schema);
}

/**
 * The field a gesture adds to a shelf: the field itself when the shelf takes whole lists
 * (ShelfDef.acceptsWholeList), else listElementRef (a list of numbers becomes its element [0]).
 */
export function shelfFieldRef(
  def: ShelfDef | undefined,
  field: string,
  ctx: SchemaContext,
): string {
  return def?.acceptsWholeList ? field : listElementRef(field, ctx);
}

/**
 * addFieldToSpec for a shelf of the view's type: a list shelf that takes one field replaces it, and
 * the type sees a field that is new on Y (ViewType.onYAdded: a time series picks its axis).
 */
export function addToShelf(
  spec: ViewSpec,
  field: string,
  shelf: ShelfId,
  def: ShelfDef | undefined,
  ctx: SchemaContext,
): ViewSpec {
  let next = addFieldToSpec(spec, field, shelf);
  if (shelf === "y" && next !== spec) {
    next = getViewType(spec.kind)?.onYAdded?.(next, field, ctx) ?? next;
  }
  if (def?.multiple !== false || (shelf !== "y" && shelf !== "tooltip")) return next;
  const only = next.encodings[shelf].filter((e) => e.field === field);
  return { ...next, encodings: { ...next.encodings, [shelf]: only } };
}

/** The result of addFieldChecked: the new spec, or the translated reason of a refusal. */
export type CheckedAdd = { spec: ViewSpec } | { refused: string };

/**
 * Adds a field the way a gesture outside the inspector does (double click or Enter in the data
 * tree, a drop on a view) with the same rule as an inspector shelf: a list of numbers becomes its
 * element [0] unless the target shelf takes whole lists (shelfFieldRef). The field goes to `shelf`
 * or where addFieldToSpec puts it (defaultShelf). It is refused when the view's mark does not use
 * that shelf or the shelf's `accepts` says no. The align of the result stays valid
 * (keepAlignValid).
 */
export function addFieldChecked(
  spec: ViewSpec,
  field: string,
  ctx: SchemaContext,
  shelf?: ShelfId,
): CheckedAdd {
  // the default shelf depends only on whether the field is Time, not on the list conversion
  const target = shelf ?? defaultShelf(spec, field);
  const def = shelfDef(spec, target);
  const ref = shelfFieldRef(def, field, ctx);
  if (!def) {
    return {
      refused: i18n.t("shelves.unused", {
        mark: i18n.t(markLabel(spec)),
        shelf: i18n.t(SHELF_NAME[target]),
      }),
    };
  }
  const verdict = def.accepts(ref, ctx, spec);
  if (verdict !== true) return { refused: i18n.t(verdict) };
  return { spec: keepAlignValid(addToShelf(spec, ref, target, def, ctx), ctx) };
}
