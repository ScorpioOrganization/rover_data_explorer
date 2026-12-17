import { useMemo } from "react";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { ChartView } from "../common/ChartView";
import type { RendererProps } from "../types";
import { histogramOption } from "./histogramOption";

const noTooltips = () => [];

/** Only X: a histogram counts the samples of one field (the server refuses a Y). */
function askedSpec(spec: ViewSpec): ViewSpec | null {
  const { x } = spec.encodings;
  if (!x) return null;
  const encodings = { x, y: [], color: null, size: null, split: null, tooltip: [] };
  return { ...spec, encodings };
}

/** Draws a histogram: the samples of a field per bin or value. */
export function HistogramRenderer(p: RendererProps<ViewSpec>) {
  const { spec } = p;
  const asked = useMemo(() => askedSpec(spec), [spec]);
  return <ChartView {...p} asked={asked} tooltips={noTooltips} draw={histogramOption} />;
}
