// The Summary view type (kind "summary"): one tile with numbers per Y field, over the time window.
// Its mark and its registration come with M3.15.
import { i18nKey } from "../../i18n/keys";
import { isTime } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { ShelfDef, ViewType } from "../types";
import { accepts, defaults } from "./defaults";
import { summaryExporters } from "./exporters";
import { SummaryInspector } from "./SummaryInspector";
import { SummaryRenderer } from "./SummaryRenderer";

const shelves: ShelfDef[] = [
  {
    id: "y",
    multiple: true,
    aggregate: true,
    bin: false,
    accepts: (field) => (isTime(field) ? i18nKey.t("summary.refuse.time") : true),
  },
  { id: "filter", multiple: true, aggregate: false, bin: false, accepts: () => true },
];

export const summaryType: ViewType<ViewSpec> = {
  kind: "summary",
  label: i18nKey.t("summary.label"),
  icon: "summary",
  help: "view.summary",
  defaults,
  accepts,
  marks: [],
  shelves,
  Inspector: SummaryInspector,
  Renderer: SummaryRenderer,
  exporters: summaryExporters,
  // every field is read on the receive times of its topic
  ignoresStamp: true,
};
