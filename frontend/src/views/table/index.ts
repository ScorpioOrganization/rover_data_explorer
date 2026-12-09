// The table view type (kind "table", mark Table): the records of one topic, one row per record
// (or per element of a message array), with sort, per column filters and the raw record drawer.
import { i18nKey } from "../../i18n/keys";
import { entryOf, isTime } from "../../model/fieldRef";
import type { Encoding } from "../../model/generated/Encoding";
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { emptyViewSpec } from "../../model/viewSpec";
import { dataExporters } from "../exporters";
import type { MarkDef, ShelfDef, ViewType } from "../types";
import { TableRenderer } from "./Renderer";
import { TableStyleInspector } from "./StyleInspector";

/** A field of a second level child table ("a[].b[].c"): the server does not query those. */
function isSecondLevel(field: string): boolean {
  return field.split("[]").length > 2;
}

/** The fields of every shelf other than Time, Y first, without repeats. */
function shelfFields(enc: Encodings): string[] {
  const all: (Encoding | null)[] = [
    ...enc.y,
    enc.x,
    enc.color,
    enc.size,
    enc.split,
    ...enc.tooltip,
  ];
  const fields = all.flatMap((e) => (e && !isTime(e.field) ? [e.field] : []));
  return [...new Set(fields)];
}

/** A field a table column can show: a known field that is not of a second level child table. */
function showable(field: string, ctx: SchemaContext): boolean {
  return ctx.field(field) !== undefined && !isSecondLevel(field);
}

function tableAccepts(enc: Encodings, ctx: SchemaContext): boolean {
  if (enc.y.length === 0 || enc.y.some((y) => isTime(y.field))) return false;
  const fields = shelfFields(enc);
  const entries = new Set(fields.map(entryOf));
  return entries.size === 1 && fields.every((f) => showable(f, ctx));
}

const table: MarkDef = {
  id: "table",
  label: i18nKey.t("table.mark.table"),
  icon: "table",
  accepts: tableAccepts,
  apply(from: ViewSpec, ctx: SchemaContext): ViewSpec {
    // every field of the shelves becomes a column, those of the first topic only
    const fields = shelfFields(from.encodings).filter((f) => showable(f, ctx));
    const first = fields[0];
    const entry = first === undefined ? null : entryOf(first);
    const keep = new Map([...from.encodings.y, ...from.encodings.tooltip].map((e) => [e.field, e]));
    const y = fields
      .filter((f) => entryOf(f) === entry)
      .map(
        (field): Encoding =>
          keep.get(field) ?? {
            field,
            aggregate: null,
            bin: null,
            time_format: null,
            use_stamp: false,
          },
      )
      // a column has no aggregation, binning, stamp switch (tables are on receive time) or time
      // format: canonical encodings
      .map((e) => ({ ...e, aggregate: null, bin: null, time_format: null, use_stamp: false }));
    return {
      ...from,
      kind: "table",
      encodings: { x: null, y, color: null, size: null, split: null, tooltip: [] },
      // one topic: nothing to align
      align: null,
      // the style keys of another kind mean nothing here
      style: from.kind === "table" ? (from.style ?? {}) : {},
    };
  },
};

/** A Y field: true, else the i18n key of the reason. */
function yAccepts(field: string, ctx: SchemaContext, spec: ViewSpec): true | string {
  if (isTime(field)) return i18nKey.t("table.refuse.time");
  if (isSecondLevel(field)) return i18nKey.t("table.refuse.secondLevel");
  const entry = entryOf(field);
  const other = spec.encodings.y.some((y) => !isTime(y.field) && entryOf(y.field) !== entry);
  if (other) return i18nKey.t("table.oneTopic");
  return ctx.field(field) !== undefined ? true : i18nKey.t("table.refuse.unknown");
}

const shelves: ShelfDef[] = [
  // a table column shows a whole list as "[1, 2, 3]" (R-M2-33)
  {
    id: "y",
    multiple: true,
    aggregate: false,
    bin: false,
    acceptsWholeList: true,
    accepts: yAccepts,
  },
  { id: "filter", multiple: true, aggregate: false, bin: false, accepts: () => true },
];

export const tableType: ViewType = {
  kind: "table",
  label: i18nKey.t("table.label"),
  icon: "table",
  help: "view.table",
  defaults: () => emptyViewSpec("table"),
  accepts: (enc, ctx) => tableAccepts(enc, ctx),
  marks: [table],
  shelves,
  Inspector: TableStyleInspector,
  Renderer: TableRenderer,
  exporters: dataExporters<ViewSpec>(),
  // tables are on receive time (R-M2-35)
  ignoresStamp: true,
};
