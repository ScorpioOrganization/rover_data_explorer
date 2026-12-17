// The Bar view type (kind "bar"): an aggregate of fields, or the number of samples, per bin or
// value of X. Its mark is in register.ts.
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { hasValue, isCategorical } from "../common2d";
import type { ShelfDef, ViewType } from "../types";
import { BarInspector } from "./BarInspector";
import { BarRenderer } from "./BarRenderer";
import { accepts, askedSpec, defaults, isBarX } from "./defaults";
import { barExporters } from "./exporters";

const shelves: ShelfDef[] = [
  {
    id: "x",
    multiple: false,
    aggregate: false,
    bin: true,
    accepts: (field, ctx) => (isBarX(field, ctx) ? true : i18nKey.t("bar.refuse.x")),
  },
  {
    id: "y",
    multiple: true,
    aggregate: true,
    bin: false,
    accepts: (field, ctx) => (hasValue(field, ctx) ? true : i18nKey.t("bar.refuse.y")),
  },
  {
    id: "split",
    multiple: false,
    aggregate: false,
    bin: false,
    accepts: (field, ctx) => (isCategorical(field, ctx) ? true : i18nKey.t("bar.refuse.split")),
  },
  { id: "filter", multiple: true, aggregate: false, bin: false, accepts: () => true },
  {
    id: "tooltip",
    multiple: true,
    aggregate: true,
    bin: false,
    accepts: (field, ctx) => (hasValue(field, ctx) ? true : i18nKey.t("bar.refuse.value")),
  },
];

export const barType: ViewType<ViewSpec> = {
  kind: "bar",
  label: i18nKey.t("bar.label"),
  icon: "bar",
  help: "view.bar",
  defaults,
  accepts,
  marks: [],
  shelves,
  Inspector: BarInspector,
  Renderer: BarRenderer,
  exporters: barExporters,
  asked: askedSpec,
};
