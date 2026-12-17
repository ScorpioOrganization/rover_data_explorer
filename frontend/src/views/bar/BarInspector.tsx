import { useTranslation } from "react-i18next";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { BarsInspector } from "../common/BarsInspector";
import type { InspectorProps } from "../types";
import { readStyle } from "./style";

/** The key of the style (style.ts) the switch sets. */
const STYLE_KEY = "stack";

/** The inspector of a bar chart: the bin of X, the title, stacked or side by side. */
export function BarInspector(p: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const checked = readStyle(p.spec.style).stack === true;
  return <BarsInspector {...p} option={{ key: STYLE_KEY, checked, label: t("bar.stack") }} />;
}
