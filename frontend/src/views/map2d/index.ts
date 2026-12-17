// The Map 2D view type (kind "map2d"): the ground plane as a path or a heatmap, with goals,
// planned paths, markers and the robot. Its marks and its registration come with M3.15.
import { i18nKey } from "../../i18n/keys";
import { isTime } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import type { ShelfDef, ViewType } from "../types";
import { accepts, defaults, isNumeric } from "./defaults";
import { map2dExporters } from "./exporters";
import { Map2dInspector } from "./Map2dInspector";
import { Map2dRenderer } from "./Map2dRenderer";

const STATE = new Set(["enum", "bool"]);

/** A field with one number per record: a number, an enum code or a bool as 0 and 1. */
const hasValue = (field: string, ctx: SchemaContext) =>
  isNumeric(field, ctx) || STATE.has(ctx.field(field)?.ty ?? "");

const axis = (id: "x" | "y"): ShelfDef => ({
  id,
  multiple: false,
  aggregate: false,
  bin: true,
  accepts: (field, ctx) => (isNumeric(field, ctx) ? true : i18nKey.t("map2d.refuse.axis")),
});

const shelves: ShelfDef[] = [
  axis("x"),
  axis("y"),
  {
    id: "color",
    multiple: false,
    aggregate: true,
    bin: false,
    accepts: (field, ctx) =>
      isTime(field) || hasValue(field, ctx) ? true : i18nKey.t("map2d.refuse.color"),
  },
  { id: "filter", multiple: true, aggregate: false, bin: false, accepts: () => true },
  {
    id: "tooltip",
    multiple: true,
    aggregate: true,
    bin: false,
    accepts: (field, ctx) => (hasValue(field, ctx) ? true : i18nKey.t("map2d.refuse.value")),
  },
];

export const map2dType: ViewType<ViewSpec> = {
  kind: "map2d",
  label: i18nKey.t("map2d.label"),
  icon: "path",
  help: "view.map2d",
  defaults,
  accepts,
  marks: [],
  shelves,
  Inspector: Map2dInspector,
  Renderer: Map2dRenderer,
  exporters: map2dExporters,
};
