import { useTranslation } from "react-i18next";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { BarsInspector } from "../common/BarsInspector";
import type { InspectorProps } from "../types";
import { readStyle } from "./style";

/** The key of the style (style.ts) the switch sets. */
const STYLE_KEY = "normalize";

/** The inspector of a histogram: the bin of X, the title, samples or percent. */
export function HistogramInspector(p: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const checked = readStyle(p.spec.style).normalize === true;
  const label = t("histogram.normalize");
  return <BarsInspector {...p} option={{ key: STYLE_KEY, checked, label }} />;
}
