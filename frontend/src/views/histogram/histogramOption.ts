// The ECharts option of a histogram: the number of samples per bin or value of one field.
import type { Table } from "apache-arrow";
import type { TFunction } from "i18next";
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { barsOption } from "../bar/barOption";
import type { EChartsOption } from "../common/echarts";
import { cellsFromTable, type Cell, type TimeDisplay } from "../common2d";
import { formatNumber } from "../timeseries/format";
import { readStyle } from "./style";

/** The cells of states in code order with a cell of 0 samples for each label that has none. */
export function fillEnumBins(cells: Cell[], labels: [number, string][]): Cell[] {
  const found = new Map(cells.map((c) => [c.x0, c]));
  for (const [code, label] of labels) {
    const cell = found.get(code);
    found.set(
      code,
      cell
        ? { ...cell, label }
        : { x0: code, x1: code, y0: null, y1: null, value: 0, count: 0, split: null, label },
    );
  }
  return [...found.values()].sort((a, b) => a.x0 - b.x0);
}

/** Every value X can have, null for a number field. */
function labelsOf(spec: ViewSpec, ctx: SchemaContext): [number, string][] | null {
  const info = ctx.field(spec.encodings.x?.field ?? "");
  if (info?.ty === "bool") {
    return [
      [0, "false"],
      [1, "true"],
    ];
  }
  return info?.ty === "enum" ? (info.enum_labels ?? []) : null;
}

export function histogramOption(
  t: Table,
  spec: ViewSpec,
  ctx: SchemaContext,
  tr: TFunction,
  time: TimeDisplay,
): EChartsOption {
  const normalize = readStyle(spec.style).normalize === true;
  const labels = labelsOf(spec, ctx);
  const found = cellsFromTable(t);
  const filled = labels ? fillEnumBins(found, labels) : found;
  const total = filled.reduce((sum, c) => sum + c.count, 0);
  const cells = filled.map((c) => ({
    ...c,
    value: normalize ? (total > 0 ? (100 * c.count) / total : 0) : c.count,
  }));
  const e = spec.encodings;
  return barsOption({
    series: [{ name: "", y: null, cells }],
    spec: { ...spec, encodings: { ...e, y: [], split: null } },
    ctx,
    tr,
    time,
    stack: false,
    valueName: normalize
      ? tr(i18nKey.t("histogram.samples_percent"))
      : tr(i18nKey.t("common2d.samples")),
    valueLine: (_, c) => {
      if (!normalize) return null;
      const value = formatNumber(Math.round(c.value * 100) / 100);
      return tr(i18nKey.t("histogram.percent"), { value });
    },
    tips: [],
  });
}
