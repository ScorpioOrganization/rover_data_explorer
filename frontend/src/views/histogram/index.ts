// The Histogram view type (kind "histogram"): how often a field has each value. Its mark is in
// register.ts.
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { hasValue } from "../common2d";
import type { ShelfDef, ViewType } from "../types";
import { accepts, askedSpec, defaults } from "./defaults";
import { histogramExporters } from "./exporters";
import { HistogramInspector } from "./HistogramInspector";
import { HistogramRenderer } from "./HistogramRenderer";

const shelves: ShelfDef[] = [
  {
    id: "x",
    multiple: false,
    aggregate: false,
    bin: true,
    accepts: (field, ctx) => (hasValue(field, ctx) ? true : i18nKey.t("histogram.refuse.x")),
  },
  { id: "filter", multiple: true, aggregate: false, bin: false, accepts: () => true },
];

export const histogramType: ViewType<ViewSpec> = {
  kind: "histogram",
  label: i18nKey.t("histogram.label"),
  icon: "histogram",
  help: "view.histogram",
  defaults,
  accepts,
  marks: [],
  shelves,
  Inspector: HistogramInspector,
  Renderer: HistogramRenderer,
  exporters: histogramExporters,
  asked: askedSpec,
};
