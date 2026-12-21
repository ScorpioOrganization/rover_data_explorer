import type { Table } from "apache-arrow";
import type { TFunction } from "i18next";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../../app/stores/timeStore";
import { errorText } from "../../app/ui/errorText";
import type { ResultMeta } from "../../data/resultMeta";
import { useViewData } from "../../data/useViewData";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { NO_ENCODINGS } from "../../model/viewSpec";
import {
  binsRaisedNote,
  isBinnedTable,
  onBinsOf,
  type TimeDisplay,
  type TooltipLayer,
  type TooltipTable,
} from "../common2d";
import type { RendererProps } from "../types";
import { NothingDrawnError, useRegisterViewHandle, type ViewHandle } from "../viewHandles";
import { optionToPng, optionToSvg, useECharts, type EChartsOption } from "./echarts";
import { emptyReason } from "./emptyReason";
import { withNotes } from "./imageNotes";
import { useLayerResults } from "./layerQueries";
import { nullStampRows } from "./nullStamps";
import { useAsOf } from "./useAsOf";
import { ViewEmptyState } from "./ViewEmptyState";
import { ViewNotes } from "./ViewNotes";
import "./chartView.css";

/** The option of a result; `view` has the height of the view and the results of the tooltip. */
export type DrawChart = (
  t: Table,
  spec: ViewSpec,
  ctx: SchemaContext,
  tr: TFunction,
  time: TimeDisplay,
  view: { height: number; tips: TooltipTable[] },
) => EChartsOption;

/**
 * A view that is one chart of one result (scatter, bar, histogram): queries, notices, empty states
 * and the image. `asked` is the spec to query (memoize it), null as long as a field is missing the
 * server needs. `draw` gets the encodings the result on screen was asked with.
 */
export function ChartView(
  p: RendererProps<ViewSpec> & {
    asked: ViewSpec | null;
    tooltips(asked: ViewSpec, ctx: SchemaContext): TooltipLayer[];
    draw: DrawChart;
    /** A click in the legend: the ECharts event `legendselectchanged` (see hiddenAfter). */
    onLegend?(event: unknown): void;
    /** What the view leaves out, and what the result says about itself. */
    notes?: string[];
    resultNotes?(table: Table, meta: ResultMeta): string[];
  },
) {
  const { spec, ctx, height, onChange, asked, tooltips, draw, onLegend } = p;
  const { t } = useTranslation();
  const query = useMemo(() => asked ?? { ...spec, encodings: NO_ENCODINGS }, [asked, spec]);
  const { table, meta, error, loading } = useViewData(query);
  const encodings = useAsOf(table, loading, query.encodings);

  // the Tooltip queries need the bins of this very query, not of the previous result
  const current = loading ? null : table;
  const tipLayers = useMemo(() => {
    const onBins = asked && onBinsOf(asked, current);
    return onBins ? tooltips(onBins, ctx) : [];
  }, [asked, current, tooltips, ctx]);
  const { results, queries } = useLayerResults(tipLayers);
  const tips = useMemo(
    () => tipLayers.map((l) => ({ encoding: l.encoding, table: results[l.id]?.table ?? null })),
    [tipLayers, results],
  );

  const utc = useTimeStore((s) => s.utc);
  const mode = useTimeStore((s) => s.timeMode);
  const option = useMemo<EChartsOption>(
    () =>
      table ? draw(table, { ...spec, encodings }, ctx, t, { utc, mode }, { height, tips }) : {},
    [draw, table, spec, encodings, ctx, t, utc, mode, height, tips],
  );
  const chartEl = useRef<HTMLDivElement>(null);
  const chart = useECharts(chartEl, option, onLegend && { legendselectchanged: onLegend });

  const reason =
    emptyReason(spec, ctx, meta, table?.numRows ?? 0, error) ??
    (asked ? null : ({ kind: "no_fields" } as const));
  const banner = reason?.kind === "tolerance_too_small" && reason.partial;
  const notes = [...(p.notes ?? [])];
  if (table && meta) notes.push(...(p.resultNotes?.(table, meta) ?? []));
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
      const problem = { field: l.encoding.field, error: errorText(failed) };
      notes.push(t("common2d.tooltip_failed", problem));
    }
  }

  const latest = useRef({ option, notes });
  useLayoutEffect(() => {
    latest.current = { option, notes };
  });
  const [handle] = useState<ViewHandle>(() => {
    const image = async <T,>(render: (o: EChartsOption, w: number, h: number) => T) => {
      const c = chart.current;
      if (!c) throw new NothingDrawnError();
      const { option, notes } = latest.current;
      const img = withNotes(option, notes, c.getWidth(), c.getHeight());
      return render(img.option, c.getWidth(), img.height);
    };
    return { toPng: async () => image(optionToPng), toSvg: () => image(optionToSvg) };
  });
  useRegisterViewHandle(spec.id, handle);

  if (reason && !banner) {
    return <ViewEmptyState reason={reason} spec={spec} onChange={onChange} />;
  }

  const rows = table ? { [isBinnedTable(table) ? "cell" : "point"]: table.numRows } : {};
  return (
    <div
      className="rde-chart-view"
      data-testid={spec.kind}
      data-point-count={rows.point}
      data-cell-count={rows.cell}
    >
      {queries}
      <div ref={chartEl} className="rde-chart-view-chart" data-testid={`${spec.kind}-chart`} />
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
