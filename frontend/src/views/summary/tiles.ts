// The rows of a summary result (interfaces.md "Query result layouts") as
// one tile per Y field.
import type { Table } from "apache-arrow";
import i18n from "../../i18n";
import type { Aggregate } from "../../model/generated/Aggregate";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { numCol, strCol, tableMeta } from "../common2d";
import { formatNumber, formatValue } from "../timeseries/format";
import { seriesLabel } from "../timeseries/series";

export interface TileState {
  label: string;
  /** The value of the state, for its colour (the one it has in the events view). */
  code: number;
  seconds: number;
  /** Share of the time window, one decimal. */
  percent: number;
}

export interface Tile {
  field: string;
  title: string;
  /** The one statistic asked for; null: the default ones. */
  aggregate: Aggregate | null;
  unit: string | null;
  /** In the order of the result; `text` is the value with its unit or state name. */
  stats: { stat: string; value: number; text: string }[];
  states: TileState[];
  /** The session has no such field (listed in rde.missing_fields). */
  missing: boolean;
}

/** Stat of the rows with the time per state. */
const TIME_IN_STATE = "time_in_state";
/** Stats of a state field that are numbers and not one of its states. */
const NOT_A_STATE = new Set(["mean", "median", "sum"]);

const boolText = (b: boolean) =>
  b ? i18n.t("timeseries.tooltip.true") : i18n.t("timeseries.tooltip.false");

function statText(stat: string, value: number, field: string, ctx: SchemaContext): string {
  const ty = ctx.field(field)?.ty;
  const isState = ty === "enum" || ty === "bool";
  if (stat === "count" || (isState && NOT_A_STATE.has(stat))) return formatNumber(value);
  return formatValue(value, field, ctx, boolText);
}

/** The value behind a state name: an enum code, 0 or 1; a code without a name is its number. */
function stateCode(label: string, field: string, ctx: SchemaContext): number {
  if (label === "false") return 0;
  if (label === "true") return 1;
  const code = ctx.field(field)?.enum_labels?.find(([, name]) => name === label)?.[0];
  const n = code ?? Number(label);
  return Number.isInteger(n) ? n : 0;
}

/** The statistics of a field without an aggregate, by its type. */
function defaultStats(field: string, ctx: SchemaContext): string[] {
  switch (ctx.field(field)?.ty) {
    case "enum":
    case "bool":
      return ["count", TIME_IN_STATE];
    case "text":
    case "text_list":
    case "float_list":
    case "int_list":
      return ["count"];
    default:
      return ["min", "max", "mean", "count"];
  }
}

/**
 * One tile per Y item of the spec, in order. `windowS` is the length of the time window, the
 * whole of the percentages. An item with an aggregate takes one row of its field, one without
 * takes the rows of its default statistics, each once, so the same field can have several tiles.
 */
export function tilesFromTable(
  t: Table,
  spec: ViewSpec,
  ctx: SchemaContext,
  windowS: number,
): Tile[] {
  const [stats, values, labels] = [strCol(t, "stat"), numCol(t, "value"), strCol(t, "label")];
  const missing = new Set((tableMeta(t, "rde.missing_fields") ?? "").split(","));
  // the rows of each field not yet in a tile
  const left = new Map<string, number[]>();
  strCol(t, "field").forEach((field, row) => {
    if (field !== null) left.set(field, [...(left.get(field) ?? []), row]);
  });

  return spec.encodings.y.map(({ field, aggregate }) => {
    const tile: Tile = {
      field,
      title: seriesLabel({ field, split: null }, ctx),
      aggregate,
      unit: ctx.field(field)?.unit ?? null,
      stats: [],
      states: [],
      missing: missing.has(field),
    };
    const rows = left.get(field) ?? [];
    const own = aggregate ? [aggregate] : defaultStats(field, ctx);
    const isBool = ctx.field(field)?.ty === "bool";
    const seen = new Set<string>();
    while (rows.length > 0 && !(aggregate && seen.size === 1)) {
      const row = rows[0] as number;
      const [stat, value, label] = [stats[row] ?? "", values[row], labels[row] ?? ""];
      // a row of the next tile of this field
      if (!own.includes(stat) || seen.has(`${stat} ${label}`)) break;
      seen.add(`${stat} ${label}`);
      rows.shift();
      if (value === null || value === undefined || !Number.isFinite(value)) continue;
      if (stat === TIME_IN_STATE) {
        const percent = windowS > 0 ? Math.round((value / windowS) * 1000) / 10 : 0;
        const code = stateCode(label, field, ctx);
        const name = isBool ? boolText(code === 1) : label;
        tile.states.push({ label: name, code, seconds: value, percent });
      } else {
        tile.stats.push({ stat, value, text: statText(stat, value, field, ctx) });
      }
    }
    // no record in the window: a lone "count 0" says less than "no value"
    const [first] = tile.stats;
    if (!aggregate && tile.stats.length === 1 && first?.stat === "count" && first.value === 0) {
      tile.stats = [];
    }
    return tile;
  });
}
