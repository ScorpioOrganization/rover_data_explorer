import type { Table } from "apache-arrow";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { Button } from "../../app/ui/Button";
import { errorText } from "../../app/ui/errorText";
import { themeColors } from "../../app/ui/themeColors";
import type { ApiError } from "../../data/api";
import { effectiveWindow, useViewData } from "../../data/useViewData";
import { entryOf, isChildField } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { effectiveTimeFormat, formatTime } from "../../model/time";
import {
  optionToPng,
  optionToSvg,
  useECharts,
  type ECharts,
  type EChartsOption,
} from "../common/echarts";
import { emptyReason } from "../common/emptyReason";
import { nullStampRows } from "../common/nullStamps";
import { ViewEmptyState } from "../common/ViewEmptyState";
import { equalScaleRanges, scaleBar, tableMeta, type Bounds } from "../common2d";
import { formatNumber } from "../timeseries/format";
import type { RendererProps } from "../types";
import { useRegisterViewHandle, type ViewHandle } from "../viewHandles";
import { areaCondition } from "./area";
import {
  GRID,
  ZOOM_IDS,
  buildMapOption,
  cellsOf,
  dataBounds,
  imageOption,
  isBinnedTable,
  keepZoom,
  movingOption,
  playheadSeries,
  unitOf,
  zoomTo,
  type LoadedOverlay,
} from "./chartOption";
import { accepts, defaults } from "./defaults";
import { layerSpecs, overlayLayerId, tooltipSpecs } from "./layers";
import { effectiveOverlays } from "./overlays";
import { robotAt } from "./robot";
import { DEFAULT_MARKERS, readStyle } from "./style";
import "./map2d.css";

/** A drag shorter than this (CSS pixels) on both axes is a click, not an area. */
const MIN_DRAG_PX = 4;

interface LayerResult {
  table: Table | null;
  error: ApiError | null;
}

/** The query of one layer: one component per layer, as their number changes with the view. */
function LayerQuery(p: {
  id: string;
  spec: ViewSpec;
  onResult(id: string, result: LayerResult | null): void;
}) {
  const { id, onResult } = p;
  const { table, error } = useViewData(p.spec);
  useEffect(() => onResult(id, { table, error }), [id, onResult, table, error]);
  useEffect(() => () => onResult(id, null), [id, onResult]);
  return null;
}

/**
 * Draws a map: the path or the cells of the view, goals and planned paths, markers and the robot
 * at the playhead, on axes with one scale. Drag pans, the wheel zooms, a double click shows
 * everything, and "Select area" draws a rectangle that can become a condition.
 */
export function Map2dRenderer({ spec, ctx, width, height, onChange }: RendererProps<ViewSpec>) {
  const { t } = useTranslation();
  const { x } = spec.encodings;
  const y = spec.encodings.y[0];
  const ready = x !== null && y !== undefined;
  // The server refuses a map without X or Y: such a view is not queried (no fields, no query).
  const asked = useMemo<ViewSpec>(
    () =>
      ready
        ? spec
        : {
            ...spec,
            encodings: { x: null, y: [], color: null, size: null, split: null, tooltip: [] },
          },
    [ready, spec],
  );
  const { table, meta, error, loading } = useViewData(asked);
  // The previous result stays on screen while the next one loads; until then it is drawn with the
  // encodings it was asked with, so old numbers never get a new name and unit.
  const [asOf, setAsOf] = useState({ table, encodings: spec.encodings });
  if ((!loading || table !== asOf.table) && asOf.encodings !== spec.encodings) {
    setAsOf({ table, encodings: spec.encodings });
  } else if (table !== asOf.table) {
    setAsOf({ ...asOf, table });
  }
  const drawn = useMemo<ViewSpec>(
    () => ({ ...spec, encodings: asOf.encodings }),
    [spec, asOf.encodings],
  );

  const layers = useMemo(() => (ready ? layerSpecs(spec, ctx).slice(1) : []), [ready, spec, ctx]);
  const tipLayers = useMemo(() => (ready ? tooltipSpecs(spec, ctx) : []), [ready, spec, ctx]);
  const [results, setResults] = useState<Record<string, LayerResult>>({});
  const onResult = useCallback((id: string, result: LayerResult | null) => {
    setResults((all) => {
      const next = { ...all };
      if (result) next[id] = result;
      else delete next[id];
      return next;
    });
  }, []);

  const playheadNs = useTimeStore((s) => s.playheadNs);
  const globalWindow = useTimeStore((s) => s.window);
  const utc = useTimeStore((s) => s.utc);
  const mode = useTimeStore((s) => s.timeMode);
  const addCondition = useWorkspaceStore((s) => s.addCondition);

  const colors = useMemo(() => themeColors(), []);
  const style = useMemo(() => readStyle(spec.style), [spec.style]);
  const markers = style.markers ?? DEFAULT_MARKERS;
  const overlays = useMemo<LoadedOverlay[]>(
    () =>
      effectiveOverlays(spec, ctx).flatMap((overlay, color) => {
        const id = overlayLayerId(overlay.id);
        const loaded = layers.some((l) => l.id === id) && results[id]?.table;
        return loaded ? [{ overlay, color, table: loaded }] : [];
      }),
    [spec, ctx, layers, results],
  );
  const tips = useMemo(
    () => tipLayers.map((l) => ({ encoding: l.encoding, table: results[l.id]?.table ?? null })),
    [tipLayers, results],
  );

  const plotWidth = Math.max(1, width - GRID.left - GRID.right);
  const plotHeight = Math.max(1, height - GRID.top - GRID.bottom);
  const full = useMemo(
    () =>
      equalScaleRanges(
        table
          ? dataBounds(
              table,
              overlays.map((o) => o.table),
              markers,
            )
          : { x: [0, 0], y: [0, 0] },
        plotWidth,
        plotHeight,
      ),
    [table, overlays, markers, plotWidth, plotHeight],
  );
  // What the user zoomed to, with the fields of the axes it belongs to; null shows everything.
  const [zoomState, setZoom] = useState<{ range: Bounds; x?: string; y?: string } | null>(null);
  const zoom =
    zoomState && zoomState.x === x?.field && zoomState.y === y?.field ? zoomState.range : null;
  const range = useMemo(() => keepZoom(zoom, full), [zoom, full]);

  const timeFormat = effectiveTimeFormat(drawn.encodings.color, mode);
  const option = useMemo(
    () =>
      buildMapOption({
        table,
        overlays,
        tips,
        spec: drawn,
        ctx,
        style,
        markers,
        full,
        height,
        colors,
        timeText: (ns) => formatTime(ns, timeFormat, ctx.startNs, utc),
      }),
    [table, overlays, tips, drawn, ctx, style, markers, full, height, colors, timeFormat, utc],
  );

  // The layers hold the time window of the view only: outside it nothing is known of the robot.
  const viewWindow = globalWindow ? effectiveWindow(spec, globalWindow) : null;
  const outside =
    playheadNs !== null &&
    viewWindow !== null &&
    (playheadNs < viewWindow.t0_ns || playheadNs > viewWindow.t1_ns);
  const robotTable = layers.some((l) => l.id === "robot") ? results.robot?.table : null;
  const hold = ctx.holdS((x && entryOf(x.field)) ?? "");
  const robot = useMemo(
    () =>
      robotTable && playheadNs !== null && !outside
        ? robotAt(robotTable, playheadNs, hold === null ? Infinity : hold * 1e9)
        : null,
    [robotTable, playheadNs, outside, hold],
  );
  // Without a playhead the planned path is the newest one of the window.
  const planNs = outside ? -Infinity : (playheadNs ?? viewWindow?.t1_ns ?? ctx.endNs);
  const moving = useMemo(() => playheadSeries(overlays, robot, planNs), [overlays, robot, planNs]);

  const chartEl = useRef<HTMLDivElement>(null);
  const chart = useECharts(chartEl, option, {
    datazoom: () => {
      const list = (chart.current?.getOption().dataZoom ?? []) as {
        start?: number;
        end?: number;
      }[];
      const part = (z: { start?: number; end?: number } | undefined, all: [number, number]) => {
        const at = (percent: number) => all[0] + (percent / 100) * (all[1] - all[0]);
        return [at(z?.start ?? 0), at(z?.end ?? 100)] as [number, number];
      };
      const asked: Bounds = { x: part(list[0], full.x), y: part(list[1], full.y) };
      const next = keepZoom(asked, full);
      // the larger part of the two axes counts, so one axis at its full length is the whole map
      const whole = list.some((z) => (z.start ?? 0) <= 0 && (z.end ?? 100) >= 100);
      setZoom(whole ? null : { range: next, x: x?.field, y: y?.field });
      // ECharts zooms the axes one by one and stops each at its own edge, which breaks the one
      // scale: the chart then gets the range the rest of the view works with.
      const slack = 1e-6 * (full.x[1] - full.x[0]);
      const moved = (["x", "y"] as const).some((k) =>
        next[k].some((v, end) => Math.abs(v - (asked[k][end] ?? v)) > slack),
      );
      if (moved) chart.current?.setOption({ dataZoom: zoomTo(next) } as EChartsOption);
    },
  });

  // The layer on top: drawn at every step of the playhead, without drawing the path again.
  const movingEl = useRef<HTMLDivElement>(null);
  const top = useMemo(() => movingOption(option, moving, range), [option, moving, range]);
  useECharts(movingEl, top);

  // A rebuild shows the whole map, so the zoom is set again. It runs after useECharts' effects (as
  // in the time series renderer), so a rebuild of this commit is set already; a chart first seen
  // here gets its option in the next commit.
  const zoomed = useRef<{ chart: ECharts | null; option: EChartsOption | null }>({
    chart: null,
    option: null,
  });
  useEffect(() => {
    const c = chart.current;
    const p = zoomed.current;
    if (!c || c.isDisposed()) {
      zoomed.current = { chart: null, option: null };
    } else if (p.chart !== c) {
      zoomed.current = { chart: c, option: null };
    } else if (p.option !== option) {
      if (zoom) c.setOption({ dataZoom: zoomTo(range) } as EChartsOption, { lazyUpdate: true });
      zoomed.current = { chart: c, option };
    }
  });

  const latest = useRef({ option, moving, range, width, height });
  useLayoutEffect(() => {
    latest.current = { option, moving, range, width, height };
  });
  const [handle] = useState<ViewHandle>(() => {
    const image = async (draw: typeof optionToPng) => {
      const l = latest.current;
      return draw(imageOption(l.option, l.moving, l.range), l.width, l.height);
    };
    return {
      toPng: () => image(optionToPng),
      toSvg: () => image(async (...a) => optionToSvg(...a)),
    };
  });
  useRegisterViewHandle(spec.id, handle);

  // The area: drawn while `selecting`, kept in metres with the fields it belongs to.
  const [selecting, setSelecting] = useState(false);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [area, setArea] = useState<{ range: Bounds; x: string; y: string } | null>(null);
  const brushEl = useRef<HTMLDivElement>(null);
  const shownArea = area && area.x === x?.field && area.y === y?.field ? area.range : null;

  const perPixel = (range.x[1] - range.x[0]) / plotWidth;
  /** The mouse inside the plot area, in pixels of the view. */
  const locate = (e: { clientX: number; clientY: number }) => {
    const rect = brushEl.current?.getBoundingClientRect();
    const inside = (v: number, from: number, size: number) =>
      Math.min(Math.max(v, from), from + size);
    return {
      x: inside(e.clientX - (rect?.left ?? 0), GRID.left, plotWidth),
      y: inside(e.clientY - (rect?.top ?? 0), GRID.top, plotHeight),
    };
  };
  const toX = (px: number) => range.x[0] + (px - GRID.left) * perPixel;
  const toY = (px: number) => range.y[1] - (px - GRID.top) * perPixel;

  const dragging = drag !== null;
  const onMove = useRef<(e: MouseEvent) => void>(() => {});
  const onUp = useRef<(e: MouseEvent) => void>(() => {});
  useLayoutEffect(() => {
    onMove.current = (e) => {
      const p = locate(e);
      setDrag((d) => d && { ...d, x1: p.x, y1: p.y });
    };
    onUp.current = (e) => {
      const p = locate(e);
      setDrag(null);
      // without the brush (the view became empty) the mouse has no place on the map
      if (!drag || !x || !y || !brushEl.current) return;
      if (Math.abs(p.x - drag.x0) < MIN_DRAG_PX && Math.abs(p.y - drag.y0) < MIN_DRAG_PX) return;
      setArea({
        range: { x: [toX(drag.x0), toX(p.x)], y: [toY(p.y), toY(drag.y0)] },
        x: x.field,
        y: y.field,
      });
      setSelecting(false);
    };
  });
  // The document follows the mouse, so a drag may end outside the view.
  useEffect(() => {
    if (!dragging) return;
    const move = (e: MouseEvent) => onMove.current(e);
    const up = (e: MouseEvent) => onUp.current(e);
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
    return () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
    };
  }, [dragging]);

  const cellCount = useMemo(
    () => (table && isBinnedTable(table) ? cellsOf(table, style).length : null),
    [table, style],
  );

  const reason =
    emptyReason(spec, ctx, meta, table?.numRows ?? 0, error) ??
    (ready ? null : ({ kind: "no_fields" } as const));
  const banner = reason?.kind === "tolerance_too_small" && reason.partial;
  const queries = [...layers, ...tipLayers].map((l) => (
    <LayerQuery key={l.id} id={l.id} spec={l.spec} onResult={onResult} />
  ));
  if (reason && !banner) {
    const noPosition = reason.kind === "no_fields" && defaults(ctx).encodings.x === null;
    return (
      <div className="rde-map-empty" data-testid="map2d">
        <ViewEmptyState reason={reason} spec={spec} onChange={onChange} />
        {noPosition && <div className="rde-map-note">{t("map2d.empty.no_position")}</div>}
      </div>
    );
  }

  const notes: string[] = [];
  if (table && meta?.downsampled) {
    notes.push(t("map2d.downsampled", { shown: table.numRows, total: meta.totalRows }));
  }
  const [unitX, unitY] = [unitOf(x?.field, ctx), unitOf(y?.field, ctx)];
  if (table && tableMeta(table, "rde.bins_raised") === "true") {
    // an axis of categories has no cell size
    const sizes = [
      [tableMeta(table, "rde.bin_x"), unitX],
      [tableMeta(table, "rde.bin_y"), unitY],
    ]
      .filter(([size]) => size)
      .map(([size, unit]) => `${formatNumber(Number(size))} ${unit}`.trim());
    notes.push(t("map2d.bins_raised", { size: sizes.join(" x ") }));
  }
  if (table && table.numRows > 0 && cellCount === 0) {
    notes.push(t("map2d.min_count_hides_all", { count: style.min_count ?? 1 }));
  }
  const nulls = nullStampRows(table);
  if (nulls.count > 0) {
    notes.push(
      t("timeseries.nullStampRows", { count: nulls.count, series: nulls.series.join(", ") }),
    );
  }
  if (robotTable && playheadNs !== null && !robot) {
    notes.push(outside ? t("map2d.playhead_outside") : t("map2d.no_pose_at_playhead"));
  }
  const failed = (id: string, name: string) => {
    const error = results[id]?.error;
    if (error) notes.push(t("map2d.layer_failed", { layer: name, error: errorText(error) }));
  };
  for (const l of layers) {
    const overlay = effectiveOverlays(spec, ctx).find((o) => overlayLayerId(o.id) === l.id);
    failed(l.id, overlay?.label ?? t("map2d.robot"));
  }
  for (const l of tipLayers) failed(l.id, l.encoding.field);

  const bar = scaleBar(perPixel);
  const pixels = (r: Bounds) => ({
    left: (r.x[0] - range.x[0]) / perPixel,
    top: (range.y[1] - r.y[1]) / perPixel,
    width: (r.x[1] - r.x[0]) / perPixel,
    height: (r.y[1] - r.y[0]) / perPixel,
  });
  const sorted = (a: number, b: number): [number, number] => [Math.min(a, b), Math.max(a, b)];
  const rectangle = drag
    ? {
        x: sorted(toX(drag.x0), toX(drag.x1)),
        y: sorted(toY(drag.y0), toY(drag.y1)),
      }
    : shownArea && { x: sorted(...shownArea.x), y: sorted(...shownArea.y) };
  // An area is about where the rover is: X and Y of one topic (the server refuses two), and not
  // the poses of a path message.
  const canSelect =
    table !== null && x !== null && !isChildField(x.field) && accepts(spec.encodings, ctx);

  return (
    <div
      className="rde-map"
      data-testid="map2d"
      data-cell-count={cellCount ?? undefined}
      data-point-count={table && cellCount === null ? table.numRows : undefined}
      onDoubleClick={(e) => {
        if (!chartEl.current?.contains(e.target as Node)) return;
        chart.current?.dispatchAction({
          type: "dataZoom",
          batch: ZOOM_IDS.map((dataZoomId) => ({ dataZoomId, start: 0, end: 100 })),
        });
      }}
    >
      {queries}
      <div ref={chartEl} className="rde-map-chart" data-testid="map2d-chart" />
      <div className="rde-map-moving">
        <div ref={movingEl} className="rde-map-chart" data-testid="map2d-moving" />
      </div>
      {rectangle && (
        <div
          className="rde-map-plot"
          style={{ left: GRID.left, top: GRID.top, width: plotWidth, height: plotHeight }}
        >
          <div className="rde-map-area" style={pixels(rectangle)} />
        </div>
      )}
      {selecting && (
        <div
          ref={brushEl}
          className="rde-map-brush"
          data-testid="map2d-brush"
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault(); // no text selection while dragging
            const p = locate(e);
            setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
          }}
        />
      )}
      <div
        className="rde-map-notes"
        style={{ left: GRID.left + 4, top: GRID.top + 4, right: GRID.right + 4 }}
      >
        {reason && <ViewEmptyState reason={reason} spec={spec} onChange={onChange} />}
        {notes.map((note) => (
          <div key={note} className="rde-map-note">
            {note}
          </div>
        ))}
      </div>
      {canSelect && (
        <div className="rde-map-tools">
          {shownArea && (
            <>
              <Button
                variant="primary"
                onClick={() => {
                  addCondition(areaCondition(spec, shownArea));
                  setArea(null);
                }}
              >
                {t("map2d.add_as_condition")}
              </Button>
              <Button onClick={() => setArea(null)}>{t("map2d.clear_area")}</Button>
            </>
          )}
          <Button aria-pressed={selecting} onClick={() => setSelecting(!selecting)}>
            {t("map2d.select_area")}
          </Button>
        </div>
      )}
      {table && bar.px > 0 && (
        <div
          className="rde-map-scale"
          data-testid="map2d-scale"
          style={{ left: GRID.left + 10, bottom: GRID.bottom + 10, width: bar.px }}
        >
          {t("map2d.scale", { value: bar.metres, unit: unitX })}
        </div>
      )}
    </div>
  );
}
