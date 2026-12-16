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
import { defaults } from "./defaults";
import { layerSpecs, tooltipSpecs } from "./layers";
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
  const { table, meta, error } = useViewData(asked);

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
        const loaded = layers.some((l) => l.id === overlay.id) && results[overlay.id]?.table;
        return loaded ? [{ overlay, color, table: loaded }] : [];
      }),
    [spec, ctx, layers, results],
  );
  const tips = useMemo(
    () => tipLayers.map((l) => ({ field: l.field, table: results[l.id]?.table ?? null })),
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
  // What the user zoomed to; null shows everything.
  const [zoom, setZoom] = useState<Bounds | null>(null);
  const range = useMemo(() => keepZoom(zoom, full), [zoom, full]);

  const timeFormat = effectiveTimeFormat(spec.encodings.color, mode);
  const option = useMemo(
    () =>
      buildMapOption({
        table,
        overlays,
        tips,
        spec,
        ctx,
        style,
        markers,
        full,
        height,
        colors,
        timeText: (ns) => formatTime(ns, timeFormat, ctx.startNs, utc),
      }),
    [table, overlays, tips, spec, ctx, style, markers, full, height, colors, timeFormat, utc],
  );

  const robotTable = layers.some((l) => l.id === "robot") ? results.robot?.table : null;
  const hold = ctx.holdS((x && entryOf(x.field)) ?? "");
  const robot = useMemo(
    () =>
      robotTable && playheadNs !== null
        ? robotAt(robotTable, playheadNs, hold === null ? Infinity : hold * 1e9)
        : null,
    [robotTable, playheadNs, hold],
  );
  // Without a playhead the planned path is the newest one of the window.
  const windowEnd = globalWindow ? effectiveWindow(spec, globalWindow).t1_ns : ctx.endNs;
  const moving = useMemo(
    () => playheadSeries(overlays, robot, playheadNs ?? windowEnd),
    [overlays, robot, playheadNs, windowEnd],
  );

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
      const everything = list.every((z) => (z.start ?? 0) <= 0 && (z.end ?? 100) >= 100);
      setZoom(everything ? null : { x: part(list[0], full.x), y: part(list[1], full.y) });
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
      if (!drag || !x || !y) return;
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

  const binned = table !== null && isBinnedTable(table);
  const notes: string[] = [];
  if (table && meta?.downsampled) {
    notes.push(t("map2d.downsampled", { shown: table.numRows, total: meta.totalRows }));
  }
  const [unitX, unitY] = [unitOf(x?.field, ctx), unitOf(y?.field, ctx)];
  if (table && tableMeta(table, "rde.bins_raised") === "true") {
    const size = (key: string) => formatNumber(Number(tableMeta(table, key)));
    notes.push(
      t("map2d.bins_raised", { x: size("rde.bin_x"), y: size("rde.bin_y"), unitX, unitY }),
    );
  }
  const nulls = nullStampRows(table);
  if (nulls.count > 0) {
    notes.push(
      t("timeseries.nullStampRows", { count: nulls.count, series: nulls.series.join(", ") }),
    );
  }
  if (robotTable && playheadNs !== null && !robot) notes.push(t("map2d.no_pose_at_playhead"));
  for (const l of [...layers, ...tipLayers]) {
    const failed = results[l.id]?.error;
    if (failed) {
      const overlay = effectiveOverlays(spec, ctx).find((o) => o.id === l.id)?.label;
      const name = "field" in l ? l.field : (overlay ?? t("map2d.robot"));
      notes.push(t("map2d.layer_failed", { layer: name, error: errorText(failed) }));
    }
  }

  const bar = scaleBar(perPixel);
  const pixels = (r: Bounds) => ({
    left: GRID.left + (r.x[0] - range.x[0]) / perPixel,
    top: GRID.top + (range.y[1] - r.y[1]) / perPixel,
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
  // An area is about where the rover is, not about the poses of a path message.
  const canSelect = table !== null && x !== null && !isChildField(x.field);

  return (
    <div
      className="rde-map"
      data-testid="map2d"
      data-cell-count={table && binned ? cellsOf(table, style).length : undefined}
      data-point-count={table && !binned ? table.numRows : undefined}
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
      {rectangle && <div className="rde-map-area" style={pixels(rectangle)} />}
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
