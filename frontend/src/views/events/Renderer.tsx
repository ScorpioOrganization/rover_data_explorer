import { Table } from "apache-arrow";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../../app/stores/timeStore";
import { Button } from "../../app/ui/Button";
import { themeColors } from "../../app/ui/themeColors";
import { useViewConditionIntervals } from "../../data/useConditionIntervals";
import { effectiveWindow, useViewData } from "../../data/useViewData";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { NO_ENCODINGS } from "../../model/viewSpec";
import { effectiveTimeFormat, formatDuration, formatTime, sessionWindow } from "../../model/time";
import {
  chartToPng,
  optionToSvg,
  useECharts,
  type ECharts,
  type EChartsOption,
} from "../common/echarts";
import { emptyReason } from "../common/emptyReason";
import { ViewEmptyState } from "../common/ViewEmptyState";
import { OVERLAY_ID, overlayLines, plotArea, withOverlayLines } from "../timeseries/buildOption";
import type { RendererProps } from "../types";
import { NothingDrawnError, useRegisterViewHandle, type ViewHandle } from "../viewHandles";
import {
  buildEventsOption,
  eventLanes,
  itemAt,
  tipText,
  type EventItem,
  type EventLane,
} from "./buildOption";
import { allLanes, askedLanes, readStyle, withStyle } from "./style";
import "./events.css";

/** The option of a view without a result yet: lanes without items. */
const EMPTY_TABLE = new Table();
/** A click or hover this close to a marker (CSS pixels) is on the marker. */
const MARKER_HIT_PX = 5;
/** Distance of the tooltip from the mouse pointer, CSS pixels. */
const TOOLTIP_OFFSET_PX = 12;
/** Width of the focus ring of a marker, CSS pixels. */
const MARKER_FOCUS_PX = 8;

/** A lane item by position: lane index in the drawn lanes, item index in the lane. */
interface ItemPos {
  lane: number;
  item: number;
}

/**
 * Draws an events and states view: lanes of bands and markers, a click (or Enter on the item
 * focused with the arrow keys) moves the playhead to the item's start, hover shows the item and
 * sets the linked hover, and the empty states.
 */
export function EventsRenderer({ spec, ctx, width, height, onChange }: RendererProps<ViewSpec>) {
  const { t, i18n } = useTranslation();
  // Hidden lanes are not requested. Without a lane to draw nothing is.
  const asked = useMemo(() => askedLanes(spec) ?? { ...spec, encodings: NO_ENCODINGS }, [spec]);
  const data = useViewData(asked);
  // While another kind's result is still shown (the query of the new kind loads), show no rows.
  const isEvents = data.meta?.kind === "events";
  const table = isEvents ? data.table : null;
  const meta = isEvents ? data.meta : null;
  const { keep, highlight } = useViewConditionIntervals(spec);
  const globalWindow = useTimeStore((s) => s.window);
  const playheadNs = useTimeStore((s) => s.playheadNs);
  const hoverNs = useTimeStore((s) => s.hoverNs);
  const utc = useTimeStore((s) => s.utc);
  const mode = useTimeStore((s) => s.timeMode);
  const { setHover, setPlayhead } = useTimeStore.getState();

  const session = useMemo(() => sessionWindow(ctx.startNs, ctx.endNs), [ctx]);
  const shown = globalWindow ? effectiveWindow(spec, globalWindow) : session;
  const w0 = shown.t0_ns;
  const w1 = shown.t1_ns;

  // The mouse over this view and the item under it; null when the pointer is elsewhere.
  const [pointer, setPointer] = useState<{
    x: number;
    y: number;
    lane: number;
    item: EventItem | null;
  } | null>(null);
  // The item chosen with the keyboard (or a click), with the lanes it indexes: new data (window,
  // conditions, lane order) makes the index pair name another item, so the choice ends.
  const [chosen, setChosen] = useState<{ lanes: EventLane[]; pos: ItemPos } | null>(null);
  const colors = useMemo(() => themeColors(), []);
  const style = useMemo(() => readStyle(spec.style), [spec.style]);
  // Not the whole spec: typing a title would rebuild the chart at every key.
  const { encodings } = spec;
  const lanes = useMemo(
    () => eventLanes(table ?? EMPTY_TABLE, { encodings }, style),
    [table, encodings, style],
  );
  const focus = chosen && chosen.lanes === lanes ? chosen.pos : null;
  const setFocus = (pos: ItemPos | null) => setChosen(pos ? { lanes, pos } : null);
  // The hover line is for the hover of other views; while the mouse is here the axis pointer
  // shows it.
  const linkedHover = pointer ? null : hoverNs;

  // Rebuilt only when data, spec, conditions or window change; the playhead and the linked hover
  // are merged into the overlay series (effect below), as in the time series.
  const option = useMemo(
    () =>
      buildEventsOption({
        table: table ?? EMPTY_TABLE,
        spec: { encodings },
        ctx,
        style,
        window: { t0_ns: w0, t1_ns: w1 },
        keep,
        highlight,
        playheadNs: null,
        hoverNs: null,
        utc,
        mode,
        colors,
        width,
      }),
    [table, encodings, ctx, style, keep, highlight, w0, w1, utc, mode, colors, width],
  );
  const lines = useMemo(
    () => overlayLines(playheadNs, linkedHover, colors),
    [playheadNs, linkedHover, colors],
  );

  const chartEl = useRef<HTMLDivElement>(null);
  const plotEl = useRef<HTMLDivElement>(null);
  const chart = useECharts(chartEl, option);

  // Pushes the mark lines after every commit in which the chart, its option or the lines changed
  // (see the time series renderer: a chart first seen here gets its option in the next commit).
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
      { lazyUpdate: true },
    );
    pushed.current = { chart: c, option, lines };
  });

  // Image exports: the live chart as PNG, the same option rendered at the view size as SVG.
  const latest = useRef({ option, lines, width, height });
  useLayoutEffect(() => {
    latest.current = { option, lines, width, height };
  });
  const [handle] = useState<ViewHandle>(() => ({
    toPng: () => {
      const c = chart.current;
      return c ? chartToPng(c) : Promise.reject(new NothingDrawnError());
    },
    toSvg: async () => {
      if (!chart.current) throw new NothingDrawnError();
      const l = latest.current;
      return optionToSvg(withOverlayLines(l.option, l.lines), l.width, l.height);
    },
  }));
  useRegisterViewHandle(spec.id, handle);

  // The size of the plot (the view minus the truncation note), for the focus ring.
  const [plotSize, setPlotSize] = useState({ w: width, h: height });
  useLayoutEffect(() => {
    const el = plotEl.current;
    if (!el) return;
    const w = el.clientWidth || width;
    const h = el.clientHeight || height;
    if (w !== plotSize.w || h !== plotSize.h) setPlotSize({ w, h });
    // the view size and the truncation note above the plot change its size
  }, [width, height, plotSize.w, plotSize.h, meta?.truncated]);

  /** The plot area of a plot of `w` x `h` pixels and the pixel to time mapping. */
  const geometry = (w: number, h: number) => {
    const area = plotArea(option, w, h);
    const span = Math.max(1, area.right - area.left);
    const laneH = (area.bottom - area.top) / Math.max(1, lanes.length);
    const xOf = (ns: number) => area.left + ((ns - w0) / (w1 - w0)) * span;
    return { area, span, laneH, xOf };
  };

  /** The pointer in the plot: position, time, lane and the item there; null outside the plot. */
  const locate = (clientX: number, clientY: number) => {
    const el = plotEl.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const { area, span, laneH } = geometry(el.clientWidth || width, el.clientHeight || height);
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < area.left || x > area.right || y < area.top || y >= area.bottom) return null;
    const ns = w0 + ((x - area.left) / span) * (w1 - w0);
    const lane = Math.min(lanes.length - 1, Math.floor((y - area.top) / laneH));
    const items = lanes[lane]?.items ?? [];
    const item = itemAt(items, ns, (MARKER_HIT_PX / span) * (w1 - w0));
    return { x, y, ns, lane, item, index: item ? items.indexOf(item) : -1 };
  };

  if (lanes.length === 0 && allLanes(spec, style).length > 0) {
    return (
      <div className="rde-ev-hidden" role="status">
        <p>{t("events.allHidden")}</p>
        <Button onClick={() => onChange(withStyle(spec, { hidden: [] }))}>
          {t("events.showAll")}
        </Button>
      </div>
    );
  }

  const rows = table?.numRows ?? 0;
  let reason = emptyReason(asked, ctx, meta, rows, data.error);
  // A state band that runs through the window has no sample in it: rows of the result are data.
  if (rows > 0 && (reason?.kind === "no_data" || reason?.kind === "all_excluded")) reason = null;
  if (reason) return <ViewEmptyState reason={reason} spec={spec} onChange={onChange} />;
  const fmt = effectiveTimeFormat(spec.encodings.x, mode);
  const timeText = (ns: number) => formatTime(ns, fmt, ctx.startNs, utc, 1e6);
  /** The text of an item: lane, label and its time or interval. */
  const describe = (field: string, it: EventItem) =>
    it.t1 > it.t0
      ? t("events.item.band", {
          lane: field,
          label: it.label,
          from: timeText(it.t0),
          to: timeText(it.t1),
          duration: formatDuration(it.t1 - it.t0),
        })
      : t("events.item.marker", { lane: field, label: it.label, at: timeText(it.t0) });

  /** One line per Tooltip field of an item: field and value. */
  const tipLines = (it: EventItem) =>
    it.tips.map((tip) =>
      t("events.tooltip.value", {
        field: ctx.field(tip.field)?.label ?? tip.field,
        value: tipText(tip, ctx, t("events.tooltip.noValue")),
      }),
    );

  const focused = focus ? lanes[focus.lane]?.items[focus.item] : undefined;
  const focusedLane = focus && focused ? lanes[focus.lane] : undefined;

  /** The first lane from `from` in direction `dir` that has items; -1 for none. */
  const laneWithItems = (from: number, dir: 1 | -1) => {
    for (let i = from; i >= 0 && i < lanes.length; i += dir) {
      if ((lanes[i]?.items.length ?? 0) > 0) return i;
    }
    return -1;
  };
  /** The item of `lane` whose start is nearest to `ns`. */
  const nearest = (lane: number, ns: number) => {
    const items = lanes[lane]?.items ?? [];
    let best = 0;
    items.forEach((it, i) => {
      if (Math.abs(it.t0 - ns) < Math.abs((items[best] as EventItem).t0 - ns)) best = i;
    });
    return best;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = (next: ItemPos | null) => {
      e.preventDefault(); // the timeline's arrow keys and the page scroll do not run
      if (next) setFocus(next);
    };
    switch (e.key) {
      case "ArrowRight":
      case "ArrowLeft": {
        const dir = e.key === "ArrowRight" ? 1 : -1;
        if (focus && focused) {
          const n = lanes[focus.lane]?.items.length ?? 0;
          step({ lane: focus.lane, item: Math.min(n - 1, Math.max(0, focus.item + dir)) });
        } else {
          const lane = laneWithItems(0, 1);
          step(lane < 0 ? null : { lane, item: nearest(lane, dir > 0 ? w0 : w1) });
        }
        break;
      }
      case "ArrowDown":
      case "ArrowUp": {
        const dir = e.key === "ArrowDown" ? 1 : -1;
        if (focus && focused) {
          const lane = laneWithItems(focus.lane + dir, dir);
          step(lane < 0 ? focus : { lane, item: nearest(lane, focused.t0) });
        } else {
          const lane = laneWithItems(dir > 0 ? 0 : lanes.length - 1, dir);
          step(lane < 0 ? null : { lane, item: nearest(lane, w0) });
        }
        break;
      }
      case "Enter":
        if (focused) {
          e.preventDefault();
          setPlayhead(focused.t0);
        }
        break;
      case "Escape":
        if (focus) {
          e.preventDefault();
          setFocus(null);
        }
        break;
    }
  };

  const geo = geometry(plotSize.w, plotSize.h);
  const ring =
    focus && focused
      ? (() => {
          const top = geo.area.top + focus.lane * geo.laneH;
          if (focused.t1 > focused.t0) {
            const x0 = Math.max(geo.area.left, geo.xOf(focused.t0));
            const x1 = Math.min(geo.area.right, geo.xOf(focused.t1));
            return { left: x0, width: Math.max(MARKER_FOCUS_PX, x1 - x0), top, height: geo.laneH };
          }
          const x = geo.xOf(focused.t0);
          return { left: x - MARKER_FOCUS_PX / 2, width: MARKER_FOCUS_PX, top, height: geo.laneH };
        })()
      : null;

  const number = new Intl.NumberFormat(i18n.language);
  const plotWidth = width;
  const tipLane = pointer?.item ? lanes[pointer.lane] : undefined;

  return (
    <div className="rde-ev" data-rows={table ? table.numRows : undefined}>
      {meta?.truncated && (
        <div className="rde-ev-note" role="status">
          {t("events.truncated", {
            shown: number.format(rows),
            total: number.format(meta.totalRows),
          })}
        </div>
      )}
      <div
        ref={plotEl}
        className="rde-ev-plot"
        data-testid="events-plot"
        data-pointer={pointer?.item ? "item" : undefined}
        tabIndex={0}
        role="group"
        aria-label={t("events.plotLabel")}
        onKeyDown={onKeyDown}
        onBlur={() => setFocus(null)}
        onMouseMove={(e) => {
          const p = locate(e.clientX, e.clientY);
          if (p) {
            setPointer({ x: p.x, y: p.y, lane: p.lane, item: p.item });
            setHover(Math.round(p.ns));
          } else if (pointer) {
            setPointer(null);
            setHover(null);
          }
        }}
        onMouseLeave={() => {
          setPointer(null);
          setHover(null);
        }}
        onClick={(e) => {
          const p = locate(e.clientX, e.clientY);
          if (!p?.item) return;
          setPlayhead(p.item.t0);
          setFocus({ lane: p.lane, item: p.index });
        }}
      >
        <div ref={chartEl} className="rde-ev-chart" data-testid="events-chart" />
        {ring && <div className="rde-ev-focus" data-testid="events-focus" style={ring} />}
        {pointer && pointer.item && tipLane && (
          <div
            role="tooltip"
            className="rde-ev-tooltip"
            style={{
              left:
                pointer.x + (pointer.x > plotWidth / 2 ? -TOOLTIP_OFFSET_PX : TOOLTIP_OFFSET_PX),
              top: pointer.y + TOOLTIP_OFFSET_PX,
              transform: pointer.x > plotWidth / 2 ? "translateX(-100%)" : undefined,
            }}
          >
            <div className="rde-ev-tooltip-lane">{tipLane.field}</div>
            <div className="rde-ev-tooltip-label" data-testid="events-tooltip-label">
              {pointer.item.label}
            </div>
            <div className="rde-ev-tooltip-time rde-mono">
              {pointer.item.t1 > pointer.item.t0
                ? t("events.tooltip.band", {
                    from: timeText(pointer.item.t0),
                    to: timeText(pointer.item.t1),
                    duration: formatDuration(pointer.item.t1 - pointer.item.t0),
                  })
                : timeText(pointer.item.t0)}
            </div>
            {tipLines(pointer.item).map((line, i) => (
              <div key={i} data-testid="events-tooltip-value">
                {line}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="rde-ev-live" data-testid="events-live" aria-live="polite">
        {focused && focusedLane
          ? [describe(focusedLane.field, focused), ...tipLines(focused)].join(", ")
          : ""}
      </div>
    </div>
  );
}
