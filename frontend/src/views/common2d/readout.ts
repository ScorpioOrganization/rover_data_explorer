// The text of the tooltip of a point or a cell.
import type { Table } from "apache-arrow";
import { AGGREGATES } from "../../builder/ChipMenu";
import i18n from "../../i18n";
import { isTime } from "../../model/fieldRef";
import type { Aggregate } from "../../model/generated/Aggregate";
import type { Encoding } from "../../model/generated/Encoding";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { formatNumber, formatValue } from "../timeseries/format";
import { tableMeta } from "./arrow";
import { cellsFromTable } from "./cells";
import { isBinnedTable, pointColumns } from "./points";
import { boolText, isState, unitOf } from "./values";

/** A Tooltip field with the result of its own query (tooltipSpecs). */
export interface TooltipTable {
  encoding: Encoding;
  table: Table | null;
}

/** Whether row `index` of both point results is the same sample of the same base topic. */
function sameRow(a: Table, b: Table, index: number): boolean {
  const time = pointColumns(a).t[index];
  return (
    tableMeta(a, "rde.base_entry") === tableMeta(b, "rde.base_entry") &&
    typeof time === "number" &&
    pointColumns(b).t[index] === time
  );
}

/** The name of a field in a tooltip: Time for `@time`. */
const nameOf = (field: string) => (isTime(field) ? i18n.t("common2d.time") : field);

/** "mean of <field>" */
export function aggregateName(field: string, aggregate: Aggregate): string {
  const key = AGGREGATES.find(([id]) => id === aggregate)?.[1];
  const name = key ? i18n.t(key) : aggregate;
  return i18n.t("common2d.tooltip.of", { aggregate: name, field: nameOf(field) });
}

/** "mean of <field>: 12 A" for an aggregate of the values of a field. */
export function aggregateLine(
  field: string,
  aggregate: Aggregate,
  v: number,
  ctx: SchemaContext,
  timeText: (ns: number) => string,
): string {
  // a count, and the mean, median or sum of states, is a number and not a value of the field
  const isNumber =
    aggregate === "count" || (isState(field, ctx) && ["mean", "median", "sum"].includes(aggregate));
  const value = isNumber
    ? formatNumber(v)
    : isTime(field)
      ? timeText(v)
      : formatValue(v, field, ctx, boolText);
  return i18n.t("common2d.tooltip.field", { field: aggregateName(field, aggregate), value });
}

/** "<field>: 10 to 20 A" for a bin. */
export function rangeLine(
  field: string,
  from: number,
  to: number,
  ctx: SchemaContext,
  timeText: (ns: number) => string,
): string {
  const [unit, end] = isTime(field) ? ["", timeText] : [unitOf(field, ctx), formatNumber];
  const ends = { from: end(from), to: end(to), unit };
  return i18n.t("common2d.tooltip.range", { field: nameOf(field), ...ends }).trim();
}

/**
 * The lines of the tooltip of one point (a row of the result) or one cell (an index into the
 * cells with at least `minCount` samples); `timeText` formats ns. The Tooltip fields are added when their result has the same rows.
 */
export function readoutLines(
  t: Table,
  index: number,
  spec: ViewSpec,
  ctx: SchemaContext,
  minCount: number,
  tips: TooltipTable[],
  timeText: (ns: number) => string,
): string[] {
  const { x, color } = spec.encodings;
  const y = spec.encodings.y[0];
  const lines: string[] = [];
  const text = (field: string, v: number) =>
    isTime(field) ? timeText(v) : formatValue(v, field, ctx, boolText);
  const fieldLine = (field: string, v: number) =>
    lines.push(i18n.t("common2d.tooltip.field", { field: nameOf(field), value: text(field, v) }));

  if (!isBinnedTable(t)) {
    const c = pointColumns(t);
    const [px, py, pc, time] = [c.x[index], c.y[index], c.color[index], c.t[index]];
    if (typeof time === "number") lines.push(timeText(time));
    // the time is the first line already
    if (x && !isTime(x.field) && typeof px === "number") fieldLine(x.field, px);
    if (y && !isTime(y.field) && typeof py === "number") fieldLine(y.field, py);
    if (color && !isTime(color.field) && typeof pc === "number") fieldLine(color.field, pc);
    for (const tip of tips) {
      if (!tip.table || isBinnedTable(tip.table) || !sameRow(t, tip.table, index)) continue;
      const v = pointColumns(tip.table).color[index];
      if (typeof v === "number") fieldLine(tip.encoding.field, v);
    }
    return lines;
  }

  const cell = cellsFromTable(t, minCount)[index];
  if (!cell) return lines;
  const aggregated = (encoding: Encoding, v: number) =>
    lines.push(aggregateLine(encoding.field, encoding.aggregate ?? "mean", v, ctx, timeText));
  // a count as colour is the line with the number of samples below
  if (color && color.aggregate !== "count") aggregated(color, cell.value);
  for (const tip of tips) {
    if (!tip.table || !isBinnedTable(tip.table)) continue;
    const same = cellsFromTable(tip.table).find(
      // the ends too: the server may have enlarged the cells of one query only
      (c) => c.x0 === cell.x0 && c.x1 === cell.x1 && c.y0 === cell.y0 && c.y1 === cell.y1,
    );
    if (same) aggregated(tip.encoding, same.value);
  }
  lines.push(i18n.t("common2d.tooltip.count", { count: cell.count }));
  const range = (field: string | undefined, from: number | null, to: number | null) => {
    if (field === undefined || from === null || to === null) return;
    // a category has no width: its value
    if (from === to) fieldLine(field, from);
    else lines.push(rangeLine(field, from, to, ctx, timeText));
  };
  range(x?.field, cell.x0, cell.x1);
  range(y?.field, cell.y0, cell.y1);
  return lines;
}

/** The lines as an element for the tooltip of ECharts. */
export function tooltipElement(lines: string[]): HTMLElement {
  // text nodes, so a name from the data is never read as HTML
  const el = document.createElement("div");
  for (const line of lines) {
    const row = document.createElement("div");
    row.textContent = line;
    el.append(row);
  }
  return el;
}
