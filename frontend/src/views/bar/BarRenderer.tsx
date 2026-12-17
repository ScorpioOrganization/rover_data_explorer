import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { ChartView } from "../common/ChartView";
import type { RendererProps } from "../types";
import { barOption } from "./barOption";
import { askedSpec, barTooltipSpecs } from "./defaults";

/** Draws bars: an aggregate of each Y field, or the number of samples, per bin or value of X. */
export function BarRenderer(p: RendererProps<ViewSpec>) {
  const { t } = useTranslation();
  const { spec } = p;
  const asked = useMemo(() => askedSpec(spec), [spec]);
  const notes: string[] = [];
  if (asked && asked.encodings.split !== spec.encodings.split) notes.push(t("bar.split_ignored"));
  if (asked && asked.encodings.y.length !== spec.encodings.y.length) notes.push(t("bar.y_once"));
  return (
    <ChartView {...p} asked={asked} tooltips={barTooltipSpecs} draw={barOption} notes={notes} />
  );
}
