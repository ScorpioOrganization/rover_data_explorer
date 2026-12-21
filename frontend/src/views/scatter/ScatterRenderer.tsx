import type { Table } from "apache-arrow";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ResultMeta } from "../../data/resultMeta";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { ChartView } from "../common/ChartView";
import { hiddenAfter } from "../common/legend";
import { tooltipSpecs } from "../common2d";
import type { RendererProps } from "../types";
import { scatterOption } from "./chartOption";
import { askedSpec } from "./defaults";
import { readStyle, withStyle } from "./style";

/** Draws a scatter: one point per record of the base topic, or the cells of a binned view. */
export function ScatterRenderer(p: RendererProps<ViewSpec>) {
  const { t } = useTranslation();
  const { spec, onChange } = p;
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
      onLegend={(event) =>
        onChange(
          withStyle(spec, { hidden: hiddenAfter(event, readStyle(spec.style).hidden ?? []) }),
        )
      }
      notes={asked && asked !== spec ? [t("scatter.cells_without_split")] : []}
      resultNotes={resultNotes}
    />
  );
}
