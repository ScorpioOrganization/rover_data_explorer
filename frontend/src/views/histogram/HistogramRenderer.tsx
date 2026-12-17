import { useMemo } from "react";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { ChartView } from "../common/ChartView";
import type { RendererProps } from "../types";
import { askedSpec } from "./defaults";
import { histogramOption } from "./histogramOption";

const noTooltips = () => [];

/** Draws a histogram: the samples of a field per bin or value. */
export function HistogramRenderer(p: RendererProps<ViewSpec>) {
  const { spec } = p;
  const asked = useMemo(() => askedSpec(spec), [spec]);
  return <ChartView {...p} asked={asked} tooltips={noTooltips} draw={histogramOption} />;
}
