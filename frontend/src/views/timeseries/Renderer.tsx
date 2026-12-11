import { Table } from "apache-arrow";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { clampWindow, useTimeStore } from "../../app/stores/timeStore";
import { themeColors } from "../../app/ui/themeColors";
import { useViewConditionIntervals } from "../../data/useConditionIntervals";
import { effectiveWindow, useViewData } from "../../data/useViewData";
import type { Interval } from "../../model/generated/Interval";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { effectiveTimeFormat, formatTime, sessionWindow } from "../../model/time";
import {
  chartToPng,
  optionToSvg,
  useECharts,
  type ECharts,
  type EChartsOption,
} from "../common/echarts";
import { emptyReason } from "../common/emptyReason";
import { ViewEmptyState } from "../common/ViewEmptyState";
import type { RendererProps } from "../types";
import { useRegisterViewHandle, type ViewHandle } from "../viewHandles";
import {
  OVERLAY_ID,
  buildTimeSeriesOption,
  overlayLines,
  plotArea,
  withOverlayLines,
} from "./buildOption";
import { drawnSeries, parseSeriesName, seriesColor, seriesLabel, seriesOf } from "./series";
import { readStyle } from "./style";
import { formatNumber, formatValue } from "./format";
import { valuesAt } from "./tooltip";
import "./timeseries.css";

/** The option of a view without a result yet: no series. */
const EMPTY_TABLE = new Table();
/** A drag shorter than this (CSS pixels) is a click, not a zoom. */
const MIN_DRAG_PX = 4;
/** Distance of the tooltip from the mouse pointer, CSS pixels. */
const TOOLTIP_OFFSET_PX = 12;

/** rde.null_stamp_rows of a result: rows left out per series because their stamp is null. */
function nullStampRows(table: Table | null): { count: number; series: string[] } {
  const text = table?.schema.metadata.get("rde.null_stamp_rows");
  if (!text) return { count: 0, series: [] };
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { count: 0, series: [] };
    }
    let count = 0;
    const series: string[] = [];
    for (const [name, n] of Object.entries(parsed)) {
      if (typeof n === "number" && n > 0) {
        count += n;
        series.push(name);
      }
    }
    return { count, series };
  } catch {
    return { count: 0, series: [] };
  }
}

/**
 * Draws a time series view: the chart, the crosshair tooltip (the previous sample of every series
 * within its hold), drag to zoom, double click to reset, and the empty states.
 */
export function TimeSeriesRenderer({
  spec,
  ctx,
  width,
  height,
  onChange,
}: RendererProps<ViewSpec>) {
  const { t } = useTranslation();
  const { table, meta, error } = useViewData(spec);
  const { keep, highlight } = useViewConditionIntervals(spec);
  const globalWindow = useTimeStore((s) => s.window);
  const playheadNs = useTimeStore((s) => s.playheadNs);
  const hoverNs = useTimeStore((s) => s.hoverNs);
  const utc = useTimeStore((s) => s.utc);
  const mode = useTimeStore((s) => s.timeMode);
  const { setHover, setWindow, resetWindow } = useTimeStore.getState();

  const session = useMemo(() => sessionWindow(ctx.startNs, ctx.endNs), [ctx]);
  const shown = globalWindow ? effectiveWindow(spec, globalWindow) : session;
  const w0 = shown.t0_ns;
  const w1 = shown.t1_ns;
  const pinned = spec.time.scope === "pinned";

  // The mouse over this chart (its own hover); null when the pointer is elsewhere.
  const [pointer, setPointer] = useState<{ x: number; y: number; ns: number } | null>(null);
  const [drag, setDrag] = useState<{ x0: number; x1: number } | null>(null);
  const colors = useMemo(() => themeColors(), []);
  const style = useMemo(() => readStyle(spec.style), [spec.style]);
  // The hover line is for the hover of other views; while the mouse is here the axis pointer
  // shows it.
  const linkedHover = pointer ? null : hoverNs;

  // The chart is rebuilt (setOption notMerge) only when its data, spec, conditions or window
  // change. The playhead and the linked hover change often (playback, the mouse over another
  // view): their mark lines are merged into the overlay series instead (effect below).
  const option = useMemo(
    () =>
      buildTimeSeriesOption({
        table: table ?? EMPTY_TABLE,
        spec,
        ctx,
        style,
        highlight,
        keep,
        window: { t0_ns: w0, t1_ns: w1 },
        playheadNs: null,
        hoverNs: null,
        utc,
        mode,
        colors,
      }),
    [table, spec, ctx, style, highlight, keep, w0, w1, utc, mode, colors],
  );
  const lines = useMemo(
    () => overlayLines(playheadNs, linkedHover, colors),
    [playheadNs, linkedHover, colors],
  );

  const chartEl = useRef<HTMLDivElement>(null);
  const plotEl = useRef<HTMLDivElement>(null);
  const chart = useECharts(chartEl, option, {
    legendselectchanged: (p) => {
      const selected = (p as { selected?: Record<string, boolean> }).selected ?? {};
      // series of the style that are not in this result keep their state
      const kept = (style.hidden ?? []).filter((name) => !(name in selected));
      const off = Object.entries(selected)
        .filter(([, on]) => !on)
        .map(([name]) => name);
      onChange({ ...spec, style: { ...spec.style, hidden: [...kept, ...off] } });
    },
  });

  // Pushes the mark lines after every commit in which the chart, its option or the lines
  // changed. It runs after useECharts' effects (declared before), so a rebuild of this commit is
  // set already. A chart first seen here gets its option from useECharts in the next commit (it
  // re-renders when it creates the chart), so the lines go there.
  const pushed = useRef<{
    chart: ECharts | null;
    option: EChartsOption | null;
    lines: unknown[] | null;
  }>({ chart: null, option: null, lines: null });
  useEffect(() => {
    const c = chart.current;
    const p = pushed.current;
    if (!c || c.isDisposed()) {
      pushed.current = { chart: null, option: null, lines: null };
      return;
    }
    if (p.chart !== c) {
      pushed.current = { chart: c, option: null, lines: null };
      return;
    }
    if (p.option === option && p.lines === lines) return;
    c.setOption(
      { series: [{ id: OVERLAY_ID, markLine: { data: lines as never } }] },
      {
        lazyUpdate: true,
      },
    );
    pushed.current = { chart: c, option, lines };
  });

  // Image exports: the live chart as PNG, the same option rendered at the view size as SVG.
  const latest = useRef({ option: withOverlayLines(option, lines), width, height });
  useLayoutEffect(() => {
    latest.current = { option: withOverlayLines(option, lines), width, height };
  });
  // One handle per mount: its functions read the chart and the latest option when called.
  const [handle] = useState<ViewHandle>(() => ({
    toPng: () => {
      const c = chart.current;
      return c ? chartToPng(c) : Promise.reject(new Error("the time series chart is not shown"));
    },
    toSvg: async () => {
      const l = latest.current;
      return optionToSvg(l.option, l.width, l.height);
    },
  }));
  useRegisterViewHandle(spec.id, handle);

  /** The pointer in the plot: position, the time under it (x clamped to the plot) and inside. */
  const locate = (clientX: number, clientY: number) => {
    const el = plotEl.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const area = plotArea(option, el.clientWidth || width, el.clientHeight || height);
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const xc = Math.min(Math.max(x, area.left), area.right);
    const span = Math.max(1, area.right - area.left);
    const ns = w0 + ((xc - area.left) / span) * (w1 - w0);
    const inside = x >= area.left && x <= area.right && y >= area.top && y <= area.bottom;
    return {
      x,
      y,
      xc,
      ns,
      inside,
      nsAt: (px: number) => w0 + ((px - area.left) / span) * (w1 - w0),
    };
  };

  /** Shows `next`: the window, or on a pinned view its pinned interval. */
  const showInterval = (next: Interval) => {
    if (pinned) onChange({ ...spec, time: { scope: "pinned", ...clampWindow(next, session) } });
    else setWindow(next);
  };

  // While dragging, the document follows the mouse, so the drag also ends outside the chart.
  const dragging = drag !== null;
  const onDragMove = useRef<(e: MouseEvent) => void>(() => {});
  const onDragEnd = useRef<(e: MouseEvent) => void>(() => {});
  useLayoutEffect(() => {
    onDragMove.current = (e) => {
      const p = locate(e.clientX, e.clientY);
      if (p) setDrag((d) => (d ? { ...d, x1: p.xc } : d));
    };
    onDragEnd.current = (e) => {
      const p = locate(e.clientX, e.clientY);
      const d = drag;
      setDrag(null);
      if (!p || !d || Math.abs(p.xc - d.x0) < MIN_DRAG_PX) return;
      const a = p.nsAt(d.x0);
      const b = p.ns;
      showInterval({ t0_ns: Math.round(Math.min(a, b)), t1_ns: Math.round(Math.max(a, b)) });
    };
  });
  useEffect(() => {
    if (!dragging) return;
    const move = (e: MouseEvent) => onDragMove.current(e);
    const up = (e: MouseEvent) => onDragEnd.current(e);
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
    return () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
    };
  }, [dragging]);

  const reason = emptyReason(spec, ctx, meta, table?.numRows ?? 0, error);
  const banner = reason?.kind === "tolerance_too_small" && reason.partial;
  if (reason && !banner) return <ViewEmptyState reason={reason} spec={spec} onChange={onChange} />;

  const nulls = nullStampRows(table);
  const fmt = effectiveTimeFormat(spec.encodings.x, mode);
  const hidden = new Set(style.hidden ?? []);
  const all = table ? seriesOf(table) : [];
  const drawn = drawnSeries(all, spec);
  const colorOf = new Map(drawn.map((s) => [s.name, seriesColor(s, spec, colors)]));
  const tooltipRows =
    pointer && table && !drag
      ? valuesAt(table, pointer.ns, meta?.downsampled ? meta.bucketNs : 0, ctx).filter(
          (r) => !hidden.has(r.series),
        )
      : [];
  const boolText = (b: boolean) =>
    b ? t("timeseries.tooltip.true") : t("timeseries.tooltip.false");
  // The plot fills the view's width (the notes and the banner only take height).
  const plotWidth = width;

  return (
    <div className="rde-ts" data-rows={table ? table.numRows : undefined}>
      {reason && <ViewEmptyState reason={reason} spec={spec} onChange={onChange} />}
      {nulls.count > 0 && (
        <div className="rde-ts-note">
          {t("timeseries.nullStampRows", { count: nulls.count, series: nulls.series.join(", ") })}
        </div>
      )}
      <div
        ref={plotEl}
        className="rde-ts-plot"
        data-testid="timeseries-plot"
        onMouseMove={(e) => {
          const p = locate(e.clientX, e.clientY);
          if (p?.inside) {
            const ns = Math.round(p.ns);
            setPointer({ x: p.x, y: p.y, ns });
            setHover(ns);
          } else if (pointer) {
            setPointer(null);
            setHover(null);
          }
        }}
        onMouseLeave={() => {
          setPointer(null);
          setHover(null);
        }}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          const p = locate(e.clientX, e.clientY);
          if (!p?.inside) return;
          e.preventDefault(); // no text selection while dragging
          setDrag({ x0: p.xc, x1: p.xc });
        }}
        onDoubleClick={(e) => {
          const p = locate(e.clientX, e.clientY);
          if (!p?.inside) return;
          if (pinned) onChange({ ...spec, time: { scope: "pinned", ...session } });
          else resetWindow();
        }}
      >
        <div ref={chartEl} className="rde-ts-chart" data-testid="timeseries-chart" />
        {drag && Math.abs(drag.x1 - drag.x0) > 0 && (
          <div
            className="rde-ts-selection"
            data-testid="timeseries-selection"
            style={{
              left: Math.min(drag.x0, drag.x1),
              width: Math.abs(drag.x1 - drag.x0),
              top: plotArea(option, plotWidth, height).top,
              bottom: (option.grid as { bottom?: number }).bottom,
            }}
          />
        )}
        {pointer && tooltipRows.length > 0 && (
          <div
            role="tooltip"
            className="rde-ts-tooltip"
            style={{
              left:
                pointer.x + (pointer.x > plotWidth / 2 ? -TOOLTIP_OFFSET_PX : TOOLTIP_OFFSET_PX),
              top: pointer.y + TOOLTIP_OFFSET_PX,
              transform: pointer.x > plotWidth / 2 ? "translateX(-100%)" : undefined,
            }}
          >
            <div className="rde-ts-tooltip-time">
              {formatTime(pointer.ns, fmt, ctx.startNs, utc, 1e6)}
            </div>
            {tooltipRows.map((r) => {
              const s = parseSeriesName(r.series);
              const value =
                r.v === null
                  ? t("timeseries.tooltip.noValue")
                  : formatValue(r.v, s.field, ctx, boolText);
              const range =
                meta?.downsampled && r.vMin !== null && r.vMax !== null && r.vMin !== r.vMax
                  ? `${formatNumber(r.vMin)} .. ${formatNumber(r.vMax)}`
                  : null;
              return (
                <div key={r.series} className="rde-ts-tooltip-row" data-series={r.series}>
                  <span
                    className="rde-ts-swatch"
                    data-tooltip-only={s.tooltip ? "true" : undefined}
                    style={{ background: colorOf.get(r.series) }}
                  />
                  <span className="rde-ts-tooltip-label">{seriesLabel(s, ctx)}</span>
                  <span className="rde-ts-tooltip-value rde-mono">
                    {value}
                    {range && <span className="rde-ts-tooltip-range">{range}</span>}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
