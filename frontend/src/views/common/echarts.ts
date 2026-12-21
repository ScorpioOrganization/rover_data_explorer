import type { EChartsOption } from "echarts";
import { BarChart, CustomChart, LineChart, ScatterChart } from "echarts/charts";
import {
  AxisPointerComponent,
  DataZoomInsideComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapContinuousComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import type { ECharts } from "echarts/core";
import { CanvasRenderer, SVGRenderer } from "echarts/renderers";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { themeColors } from "../../app/ui/themeColors";

// Only the parts of ECharts the views use, registered once (keeps the bundle small).
echarts.use([
  BarChart,
  LineChart,
  ScatterChart,
  CustomChart,
  GridComponent,
  TooltipComponent,
  AxisPointerComponent,
  LegendComponent,
  TitleComponent,
  MarkLineComponent,
  MarkAreaComponent,
  DataZoomInsideComponent,
  VisualMapContinuousComponent,
  CanvasRenderer,
  SVGRenderer,
]);

export type { ECharts, EChartsOption };

/**
 * An ECharts instance (canvas renderer) in the element of `ref`, resized with the element. The
 * option replaces the previous one on every change (memoize it). `events` maps ECharts event
 * names to handlers.
 */
export function useECharts(
  ref: RefObject<HTMLDivElement | null>,
  option: EChartsOption,
  events?: Record<string, (p: unknown) => void>,
): RefObject<ECharts | null> {
  const chart = useRef<ECharts | null>(null);
  // The instance as state, so that the option and event effects run again when it is created.
  const [instance, setInstance] = useState<ECharts | null>(null);
  const mounted = useRef<{
    el: HTMLDivElement;
    instance: ECharts;
    observer: ResizeObserver | null;
  }>(null);

  function disposeMounted() {
    const m = mounted.current;
    if (!m) return;
    m.observer?.disconnect();
    m.instance.dispose();
    mounted.current = null;
    chart.current = null;
  }

  // Runs after every commit on purpose: the element of the ref may appear, change or go away at
  // any render. It only sets state when the element changed, so it cannot loop.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = ref.current;
    if (mounted.current?.el === el) return;
    disposeMounted();
    if (!el) {
      setInstance(null);
      return;
    }
    const created = echarts.init(el, undefined, { renderer: "canvas" });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => created.resize());
    observer?.observe(el);
    mounted.current = { el, instance: created, observer };
    chart.current = created;
    setInstance(created);
  });

  useEffect(() => disposeMounted, []);

  useEffect(() => {
    // the element effect above may have disposed the instance in this same commit
    if (instance && !instance.isDisposed()) {
      instance.setOption(option, { notMerge: true, lazyUpdate: true });
    }
  }, [instance, option]);

  const latestEvents = useRef(events);
  useLayoutEffect(() => {
    latestEvents.current = events;
  });
  const names = Object.keys(events ?? {})
    .sort()
    .join(",");
  useEffect(() => {
    if (!instance || !names) return;
    const bound = names.split(",").map((name) => {
      const handler = (params: unknown) => latestEvents.current?.[name]?.(params);
      instance.on(name, handler);
      return [name, handler] as const;
    });
    return () => {
      // The instance may be disposed already (element gone, unmount); ECharts warns on off() then.
      if (instance.isDisposed()) return;
      for (const [name, handler] of bound) instance.off(name, handler);
    };
  }, [instance, names]);

  return chart;
}

function dataUrlToBlob(url: string): Blob {
  const [head = "", data = ""] = url.split(",", 2);
  const type = /^data:([^;,]+)/.exec(head)?.[1] ?? "application/octet-stream";
  if (!head.endsWith(";base64")) return new Blob([decodeURIComponent(data)], { type });
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type });
}

/** The chart as a PNG at pixel ratio 2 on the theme background (--rde-bg). */
export async function chartToPng(chart: ECharts): Promise<Blob> {
  const bg = themeColors().bg;
  const url = chart.getDataURL({
    type: "png",
    pixelRatio: 2,
    backgroundColor: bg || undefined,
  });
  return dataUrlToBlob(url);
}

/** Renders an option that is not on the page as chartToPng does, for a view made of layers. */
export async function optionToPng(
  option: EChartsOption,
  width: number,
  height: number,
): Promise<Blob> {
  const el = document.createElement("div");
  const chart = echarts.init(el, undefined, { renderer: "canvas", width, height });
  try {
    chart.setOption({ ...option, animation: false });
    return await chartToPng(chart);
  } finally {
    chart.dispose();
  }
}

/** Renders an option without the page (ECharts server side SVG renderer) to an SVG file. */
export function optionToSvg(option: EChartsOption, width: number, height: number): Blob {
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width, height });
  try {
    const bg = themeColors().bg;
    chart.setOption({
      ...(bg ? { backgroundColor: bg } : {}),
      ...option,
      animation: false,
    });
    return new Blob([chart.renderToSVGString()], { type: "image/svg+xml" });
  } finally {
    chart.dispose();
  }
}
