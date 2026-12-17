// The Scatter view type (kind "scatter"): one field over another as points, or as cells with a bin
// on X or Y. Its marks and its registration come with M3.15.
import { i18nKey } from "../../i18n/keys";
import { isTime } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { ShelfDef, ViewType } from "../types";
import { accepts, defaults, hasValue, isDrawable, isNumeric } from "./defaults";
import { scatterExporters } from "./exporters";
import { ScatterInspector } from "./ScatterInspector";
import { ScatterRenderer } from "./ScatterRenderer";

/** Column types a split may use: few distinct values. */
const CATEGORICAL = new Set(["text", "enum", "bool", "int", "uint"]);

const axis = (id: "x" | "y"): ShelfDef => ({
  id,
  multiple: false,
  aggregate: false,
  bin: true,
  accepts: (field, ctx) => (isDrawable(field, ctx) ? true : i18nKey.t("scatter.refuse.axis")),
});

const shelves: ShelfDef[] = [
  axis("x"),
  axis("y"),
  {
    id: "color",
    multiple: false,
    aggregate: true,
    bin: false,
    accepts: (field, ctx) => (isDrawable(field, ctx) ? true : i18nKey.t("scatter.refuse.color")),
  },
  {
    id: "size",
    multiple: false,
    aggregate: false,
    bin: false,
    accepts: (field, ctx) => (isNumeric(field, ctx) ? true : i18nKey.t("scatter.refuse.size")),
  },
  {
    id: "split",
    multiple: false,
    aggregate: false,
    bin: false,
    accepts: (field, ctx) =>
      !isTime(field) && CATEGORICAL.has(ctx.field(field)?.ty ?? "")
        ? true
        : i18nKey.t("scatter.refuse.split"),
  },
  { id: "filter", multiple: true, aggregate: false, bin: false, accepts: () => true },
  {
    id: "tooltip",
    multiple: true,
    aggregate: true,
    bin: false,
    accepts: (field, ctx) => (hasValue(field, ctx) ? true : i18nKey.t("scatter.refuse.value")),
  },
];

export const scatterType: ViewType<ViewSpec> = {
  kind: "scatter",
  label: i18nKey.t("scatter.label"),
  icon: "scatter",
  help: "view.scatter",
  defaults,
  accepts,
  marks: [],
  shelves,
  Inspector: ScatterInspector,
  Renderer: ScatterRenderer,
  exporters: scatterExporters,
};
