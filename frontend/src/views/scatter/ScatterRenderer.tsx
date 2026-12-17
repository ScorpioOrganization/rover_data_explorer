import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../../app/stores/timeStore";
import { errorText } from "../../app/ui/errorText";
import { useViewData } from "../../data/useViewData";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { optionToPng, optionToSvg, useECharts, type EChartsOption } from "../common/echarts";
import { emptyReason } from "../common/emptyReason";
import { useLayerResults } from "../common/layerQueries";
import { nullStampRows } from "../common/nullStamps";
import { useAsOf } from "../common/useAsOf";
import { ViewEmptyState } from "../common/ViewEmptyState";
import { ViewNotes } from "../common/ViewNotes";
import { binsRaisedNote, isBinnedTable, tooltipSpecs } from "../common2d";
import type { RendererProps } from "../types";
import { useRegisterViewHandle, type ViewHandle } from "../viewHandles";
import { scatterOption } from "./chartOption";
import { isBinned } from "./defaults";
import "./scatter.css";

/**
 * The spec to query: nothing without X or Y (the server refuses it), cells without Split and Size
 * (cells of several split values would cover each other).
 */
function askedSpec(spec: ViewSpec): ViewSpec {
  const e = spec.encodings;
  if (!e.x || e.y.length === 0) {
    const none = { x: null, y: [], color: null, size: null, split: null, tooltip: [] };
    return { ...spec, encodings: none };
  }
  if (!isBinned(spec) || (!e.split && !e.size)) return spec;
  return { ...spec, encodings: { ...e, split: null, size: null } };
}

/** Draws a scatter: one point per record of the base topic, or the cells of a binned view. */
export function ScatterRenderer({ spec, ctx, height, onChange }: RendererProps<ViewSpec>) {
  const { t } = useTranslation();
  const asked = useMemo(() => askedSpec(spec), [spec]);
  const ready = asked.encodings.x !== null;
  const { table, meta, error, loading } = useViewData(asked);
  const encodings = useAsOf(table, loading, asked.encodings);

  const tipLayers = useMemo(() => (ready ? tooltipSpecs(asked, ctx) : []), [ready, asked, ctx]);
  const { results, queries } = useLayerResults(tipLayers);
  const tips = useMemo(
    () => tipLayers.map((l) => ({ encoding: l.encoding, table: results[l.id]?.table ?? null })),
    [tipLayers, results],
  );

  const utc = useTimeStore((s) => s.utc);
  const mode = useTimeStore((s) => s.timeMode);
  const option = useMemo<EChartsOption>(
    () =>
      table
        ? scatterOption(table, { ...spec, encodings }, ctx, t, { utc, mode }, { height, tips })
        : {},
    [table, spec, encodings, ctx, t, utc, mode, height, tips],
  );
  const chartEl = useRef<HTMLDivElement>(null);
  const chart = useECharts(chartEl, option);

  const latest = useRef(option);
  useLayoutEffect(() => {
    latest.current = option;
  });
  const [handle] = useState<ViewHandle>(() => {
    const image = async <T,>(draw: (o: EChartsOption, w: number, h: number) => T) => {
      const c = chart.current;
      if (!c) throw new Error("the scatter has no chart to draw");
      return draw(latest.current, c.getWidth(), c.getHeight());
    };
    return { toPng: async () => image(optionToPng), toSvg: () => image(optionToSvg) };
  });
  useRegisterViewHandle(spec.id, handle);

  const reason =
    emptyReason(spec, ctx, meta, table?.numRows ?? 0, error) ??
    (ready ? null : ({ kind: "no_fields" } as const));
  const banner = reason?.kind === "tolerance_too_small" && reason.partial;
  if (reason && !banner) {
    return <ViewEmptyState reason={reason} spec={spec} onChange={onChange} />;
  }

  const notes: string[] = [];
  if (table && meta?.downsampled) {
    notes.push(t("scatter.downsampled", { shown: table.numRows, total: meta.totalRows }));
  }
  if (asked !== spec) notes.push(t("scatter.cells_without_split"));
  const raised = table && binsRaisedNote(table, { ...spec, encodings }, ctx, t);
  if (raised) notes.push(raised);
  const nulls = nullStampRows(table);
  if (nulls.count > 0) {
    notes.push(
      t("timeseries.nullStampRows", { count: nulls.count, series: nulls.series.join(", ") }),
    );
  }
  for (const l of tipLayers) {
    const failed = results[l.id]?.error;
    if (failed) {
      notes.push(
        t("scatter.tooltip_failed", { field: l.encoding.field, error: errorText(failed) }),
      );
    }
  }
  return (
    <div
      className="rde-scatter"
      data-testid="scatter"
      data-point-count={table && !isBinnedTable(table) ? table.numRows : undefined}
      data-cell-count={table && isBinnedTable(table) ? table.numRows : undefined}
    >
      {queries}
      <div ref={chartEl} className="rde-scatter-chart" data-testid="scatter-chart" />
      <ViewNotes
        reason={reason}
        notes={notes}
        spec={spec}
        onChange={onChange}
        style={{ left: 68, top: 40, right: 100 }}
      />
    </div>
  );
}
