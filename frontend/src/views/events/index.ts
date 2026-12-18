// The events and states view type (kind "events", mark Events): one lane per Y field, state fields
// as coloured bands, counters and other changes as markers. Each lane uses its own topic's receive
// times, so fields of any topics need no alignment.
import { i18nKey } from "../../i18n/keys";
import { isChildField, isTime } from "../../model/fieldRef";
import type { Encoding } from "../../model/generated/Encoding";
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { emptyViewSpec } from "../../model/viewSpec";
import { dataExporters, imageExporters } from "../exporters";
import type { MarkDef, ShelfDef, ViewType } from "../types";
import { EventsRenderer } from "./Renderer";
import { askedLanes, keepLanesValid } from "./style";
import { EventsStyleInspector } from "./StyleInspector";

/** Column types a lane can show: states (enum, bool, text) and counters or other integers. */
const LANE_TYPES = new Set(["enum", "bool", "text", "int", "uint"]);

/** A lane field: true, else the i18n key of the reason. */
function laneReason(field: string, ctx: SchemaContext): true | string {
  if (isTime(field)) return i18nKey.t("events.refuse.time");
  const info = ctx.field(field);
  if (!info) return i18nKey.t("events.refuse.unknown");
  // the server computes no events of message array fields (as events.parquet, M1.11)
  if (isChildField(field)) return i18nKey.t("events.refuse.child");
  return LANE_TYPES.has(info.ty) ? true : i18nKey.t("events.refuse.notState");
}

/** Column types of a list: no single value to show. */
const LIST_TYPES = new Set(["float_list", "int_list", "text_list"]);

/** A Tooltip field (one value at the time of an event): true, else the i18n key of the reason. */
function tooltipReason(field: string, ctx: SchemaContext): true | string {
  if (isTime(field)) return i18nKey.t("events.refuse.time");
  const info = ctx.field(field);
  if (!info) return i18nKey.t("events.refuse.unknown");
  if (isChildField(field)) return i18nKey.t("events.refuse.child");
  return LIST_TYPES.has(info.ty) ? i18nKey.t("events.refuse.tooltipList") : true;
}

function eventsAccepts(enc: Encodings, ctx: SchemaContext): boolean {
  if (enc.x !== null && !isTime(enc.x.field)) return false;
  return enc.y.length > 0 && enc.y.every((y) => laneReason(y.field, ctx) === true);
}

/** An encoding as a lane takes it: no aggregation, binning, time format or stamp switch. */
function canonical(e: Encoding): Encoding {
  return { ...e, aggregate: null, bin: null, time_format: null, use_stamp: false };
}

const events: MarkDef = {
  id: "events",
  label: i18nKey.t("events.mark.events"),
  icon: "events",
  accepts: eventsAccepts,
  apply(from: ViewSpec, ctx: SchemaContext): ViewSpec {
    const fitting = (list: Encoding[], reason: typeof laneReason) =>
      list.filter((e) => reason(e.field, ctx) === true).map(canonical);
    const e = from.encodings;
    return {
      ...from,
      kind: "events",
      encodings: {
        x: null,
        y: fitting(e.y, laneReason),
        color: null,
        size: null,
        split: null,
        tooltip: fitting(e.tooltip, tooltipReason),
      },
      // every lane on its own topic's times: nothing to align
      align: null,
      // the style keys of another kind mean nothing here
      style: from.kind === "events" ? (from.style ?? {}) : {},
    };
  },
};

const shelves: ShelfDef[] = [
  {
    id: "y",
    multiple: true,
    aggregate: false,
    bin: false,
    accepts: (field, ctx) => laneReason(field, ctx),
  },
  { id: "filter", multiple: true, aggregate: false, bin: false, accepts: () => true },
  {
    id: "tooltip",
    multiple: true,
    aggregate: false,
    bin: false,
    accepts: (field, ctx) => tooltipReason(field, ctx),
  },
];

export const eventsType: ViewType = {
  kind: "events",
  label: i18nKey.t("events.label"),
  icon: "events",
  help: "view.events",
  defaults: () => emptyViewSpec("events"),
  accepts: (enc, ctx) => eventsAccepts(enc, ctx),
  marks: [events],
  shelves,
  Inspector: EventsStyleInspector,
  Renderer: EventsRenderer,
  exporters: [...imageExporters<ViewSpec>(), ...dataExporters<ViewSpec>(askedLanes)],
  asked: askedLanes,
  nothingShown: (spec) => askedLanes(spec) === null,
  // lanes are on receive time; the query ignores use_stamp
  ignoresStamp: true,
  keepStyleValid: keepLanesValid,
};
