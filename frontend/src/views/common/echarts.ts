import type { EChartsOption } from "echarts";
import { CustomChart, LineChart, ScatterChart } from "echarts/charts";
import {
  AxisPointerComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import type { ECharts } from "echarts/core";
import { CanvasRenderer, SVGRenderer } from "echarts/renderers";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { themeColors } from "../../app/ui/themeColors";

// Only the parts of ECharts the views use, registered once (keeps the bundle small).
echarts.use([
  LineChart,
  ScatterChart,
  CustomChart,
  GridComponent,
  TooltipComponent,
  AxisPointerComponent,
  LegendComponent,
  MarkLineComponent,
  MarkAreaComponent,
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

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const instance = echarts.init(el, undefined, { renderer: "canvas" });
    chart.current = instance;
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => instance.resize());
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, [ref]);

  useEffect(() => {
    chart.current?.setOption(option, { notMerge: true, lazyUpdate: true });
  }, [option]);

  const latestEvents = useRef(events);
  useLayoutEffect(() => {
    latestEvents.current = events;
  });
  const names = Object.keys(events ?? {})
    .sort()
    .join(",");
  useEffect(() => {
    const instance = chart.current;
    if (!instance || !names) return;
    const bound = names.split(",").map((name) => {
      const handler = (params: unknown) => latestEvents.current?.[name]?.(params);
      instance.on(name, handler);
      return [name, handler] as const;
    });
    return () => {
      for (const [name, handler] of bound) instance.off(name, handler);
    };
  }, [names]);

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
