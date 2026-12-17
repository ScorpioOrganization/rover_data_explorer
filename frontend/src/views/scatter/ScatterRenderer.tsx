import type { Table } from "apache-arrow";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ResultMeta } from "../../data/resultMeta";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { ChartView } from "../common/ChartView";
import { tooltipSpecs } from "../common2d";
import type { RendererProps } from "../types";
import { scatterOption } from "./chartOption";
import { isBinned } from "./defaults";

/**
 * The spec to query: none without X or Y, cells without Split and Size (cells of several split
 * values would cover each other).
 */
function askedSpec(spec: ViewSpec): ViewSpec | null {
  const e = spec.encodings;
  if (!e.x || e.y.length === 0) return null;
  if (!isBinned(spec) || (!e.split && !e.size)) return spec;
  return { ...spec, encodings: { ...e, split: null, size: null } };
}

/** Draws a scatter: one point per record of the base topic, or the cells of a binned view. */
export function ScatterRenderer(p: RendererProps<ViewSpec>) {
  const { t } = useTranslation();
  const { spec } = p;
  const asked = useMemo(() => askedSpec(spec), [spec]);
  const resultNotes = useCallback(
    (table: Table, meta: ResultMeta) =>
      meta.downsampled
        ? [t("scatter.downsampled", { shown: table.numRows, total: meta.totalRows })]
        : [],
    [t],
  );
  return (
    <ChartView
      {...p}
      asked={asked}
      tooltips={tooltipSpecs}
      draw={scatterOption}
      notes={asked && asked !== spec ? [t("scatter.cells_without_split")] : []}
      resultNotes={resultNotes}
    />
  );
}
