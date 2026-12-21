// The time series view type (kind "timeseries", mark Line): numeric, enum and bool fields over
// Time, each series at its own topic's times (decision 0013).
import { i18nKey } from "../../i18n/keys";
import { isTime } from "../../model/fieldRef";
import type { Encoding } from "../../model/generated/Encoding";
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { emptyViewSpec } from "../../model/viewSpec";
import { themeColors } from "../../app/ui/themeColors";
import { dataExporters, imageExporters } from "../exporters";
import type { MarkDef, ShelfDef, ViewType } from "../types";
import {
  AXIS_NAME,
  assignAllAxes,
  assignAxis,
  axisChoices,
  keepAxesValid,
  moveToAxis,
  usedAxes,
} from "./axes";
import { TimeSeriesRenderer } from "./Renderer";
import { seriesColor } from "./series";
import { axisOf, readStyle } from "./style";
import { TimeSeriesStyleInspector } from "./StyleInspector";

/** Column types a series can draw: the server reads them as numbers (bool as 0 and 1). */
const NUMERIC = new Set(["float", "int", "uint", "enum", "bool"]);
/** Column types a split may use: few distinct values. */
const CATEGORICAL = new Set(["text", "enum", "bool", "int", "uint"]);

/** True when `field` is a numeric, enum or bool field of the session. */
function isNumeric(field: string, ctx: SchemaContext): boolean {
  const ty = ctx.field(field)?.ty;
  return ty !== undefined && NUMERIC.has(ty);
}

/** A Y field: true, else the i18n key of the reason. */
function numericReason(field: string, ctx: SchemaContext): true | string {
  if (isTime(field)) return i18nKey.t("timeseries.refuse.timeIsX");
  return isNumeric(field, ctx) ? true : i18nKey.t("timeseries.refuse.notNumeric");
}

/** A Tooltip field: as a Y field; the server reads its values as numbers, so no text. */
function tooltipReason(field: string, ctx: SchemaContext): true | string {
  if (ctx.field(field)?.ty === "text") return i18nKey.t("shelves.refuse.textTooltip");
  return numericReason(field, ctx);
}

function lineAccepts(enc: Encodings, ctx: SchemaContext): boolean {
  if (enc.x !== null && !isTime(enc.x.field)) return false;
  return enc.y.length > 0 && enc.y.every((y) => isNumeric(y.field, ctx));
}

const line: MarkDef = {
  id: "line",
  label: i18nKey.t("timeseries.mark.line"),
  icon: "line",
  accepts: lineAccepts,
  apply(from: ViewSpec, ctx: SchemaContext): ViewSpec {
    const e = from.encodings;
    const own = from.kind === "timeseries";
    // the bins and aggregates of another kind would draw means where the user expects the samples
    const raw = (x: Encoding) => (own ? x : { ...x, aggregate: null, bin: null });
    const numeric = (list: Encoding[]) => list.filter((x) => isNumeric(x.field, ctx)).map(raw);
    const split = e.split && CATEGORICAL.has(ctx.field(e.split.field)?.ty ?? "") ? e.split : null;
    const next: ViewSpec = {
      ...from,
      kind: "timeseries",
      encodings: {
        x: e.x && isTime(e.x.field) ? raw(e.x) : null,
        y: numeric(e.y),
        color: null,
        size: null,
        split,
        tooltip: numeric(e.tooltip),
      },
      // the style keys of another kind mean nothing here
      style: own ? (from.style ?? {}) : {},
    };
    return own ? next : assignAllAxes(next, ctx);
  },
};

const shelves: ShelfDef[] = [
  {
    id: "x",
    multiple: false,
    aggregate: false,
    bin: true,
    accepts: (field) => (isTime(field) ? true : i18nKey.t("timeseries.refuse.xIsTime")),
  },
  {
    id: "y",
    multiple: true,
    aggregate: true,
    bin: false,
    accepts: (field, ctx) => numericReason(field, ctx),
  },
  {
    id: "split",
    multiple: false,
    aggregate: false,
    bin: false,
    accepts: (field, ctx) =>
      !isTime(field) && CATEGORICAL.has(ctx.field(field)?.ty ?? "")
        ? true
        : i18nKey.t("timeseries.refuse.splitCategorical"),
  },
  { id: "filter", multiple: true, aggregate: false, bin: false, accepts: () => true },
  {
    id: "tooltip",
    multiple: true,
    aggregate: true,
    bin: false,
    accepts: (field, ctx) => tooltipReason(field, ctx),
  },
];

export const timeSeriesType: ViewType = {
  kind: "timeseries",
  label: i18nKey.t("timeseries.label"),
  icon: "line",
  help: "view.timeseries",
  defaults: () => emptyViewSpec("timeseries"),
  accepts: (enc, ctx) => lineAccepts(enc, ctx),
  marks: [line],
  shelves,
  Inspector: TimeSeriesStyleInspector,
  Renderer: TimeSeriesRenderer,
  exporters: [...imageExporters<ViewSpec>(), ...dataExporters<ViewSpec>()],
  yAxes: {
    count: (spec) => usedAxes(spec).length,
    of: (spec, field) => axisOf(readStyle(spec.style), field),
    choices: (spec, field) =>
      axisChoices(spec, field).map((axis) => ({ axis, name: AXIS_NAME[axis] ?? "" })),
    move: moveToAxis,
    color: (spec, field) =>
      spec.encodings.split ? null : seriesColor({ field, split: null }, spec, themeColors()),
  },
  onYAdded: assignAxis,
  keepStyleValid: keepAxesValid,
};
