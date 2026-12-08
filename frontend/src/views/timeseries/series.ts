// The series of a time series result (interfaces.md "Query result layouts"): rows `series`,
// `t_ns`, `v`, `v_min`, `v_max`, grouped by series. Series names are "<field>",
// "<field>|<split value>" or "tooltip:<field>"; a row with a null `v` is a break of the line.
import type { Table } from "apache-arrow";
import { numberColumn } from "../../data/arrow";
import { entryOf } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";

/** Prefix of the undrawn series of the Tooltip shelf. */
export const TOOLTIP_PREFIX = "tooltip:";

export interface Series {
  name: string;
  /** The FieldRef of the series. */
  field: string;
  /** The split value, null without split. */
  split: string | null;
  /** A series of the Tooltip shelf: listed in the tooltip, not drawn. */
  tooltip: boolean;
  /** Times (ns) in ascending order and the values of the rows; NaN for null. */
  t: number[];
  v: number[];
  vMin: number[];
  vMax: number[];
}

/** Field, split value and tooltip flag of a series name. */
export function parseSeriesName(name: string): {
  field: string;
  split: string | null;
  tooltip: boolean;
} {
  const tooltip = name.startsWith(TOOLTIP_PREFIX);
  const rest = tooltip ? name.slice(TOOLTIP_PREFIX.length) : name;
  // A FieldRef has no "|", so the first one starts the split value.
  const bar = rest.indexOf("|");
  return bar < 0
    ? { field: rest, split: null, tooltip }
    : { field: rest.slice(0, bar), split: rest.slice(bar + 1), tooltip };
}

const cache = new WeakMap<Table, Series[]>();

/**
 * The series of a result in the order of their first row (the server sends the Y series in shelf
 * order, then the tooltip series), each sorted by time. Cached per table. A table without the
 * columns (an empty placeholder) has no series.
 */
export function seriesOf(table: Table): Series[] {
  const cached = cache.get(table);
  if (cached) return cached;
  const names = table.getChild("series");
  const cols = ["t_ns", "v", "v_min", "v_max"];
  if (!names || cols.some((c) => !table.getChild(c))) {
    cache.set(table, []);
    return [];
  }
  const [t, v, lo, hi] = cols.map((c) => numberColumn(table, c)) as [
    Float64Array,
    Float64Array,
    Float64Array,
    Float64Array,
  ];
  const byName = new Map<string, number[]>();
  for (let i = 0; i < names.length; i++) {
    const name = String(names.get(i) ?? "");
    let rows = byName.get(name);
    if (!rows) byName.set(name, (rows = []));
    rows.push(i);
  }
  const out: Series[] = [];
  for (const [name, rows] of byName) {
    rows.sort((a, b) => (t[a] as number) - (t[b] as number) || a - b);
    out.push({
      name,
      ...parseSeriesName(name),
      t: rows.map((i) => t[i] as number),
      v: rows.map((i) => v[i] as number),
      vMin: rows.map((i) => lo[i] as number),
      vMax: rows.map((i) => hi[i] as number),
    });
  }
  cache.set(table, out);
  return out;
}

/**
 * The drawn series (not tooltip) in Y shelf order: for each Y field its series in result order,
 * then any other drawn series of the result. Colours follow this order.
 */
export function drawnSeries(all: Series[], spec: ViewSpec): Series[] {
  const drawn = all.filter((s) => !s.tooltip);
  const out: Series[] = [];
  for (const y of spec.encodings.y) {
    for (const s of drawn) if (s.field === y.field && !out.includes(s)) out.push(s);
  }
  for (const s of drawn) if (!out.includes(s)) out.push(s);
  return out;
}

/** True when the field's topic is on change (its values hold until the next sample). */
export function isOnChange(field: string, ctx: SchemaContext): boolean {
  const entry = entryOf(field);
  return entry !== null && ctx.topic(entry)?.timing.class.type === "on_change";
}

/** The text of a series in the legend and the tooltip: the field label (or ref) and the split. */
export function seriesLabel(
  s: { field: string; split: string | null },
  ctx: SchemaContext,
): string {
  const base = ctx.field(s.field)?.label ?? s.field;
  return s.split === null ? base : `${base} | ${s.split}`;
}

/** NaN (null in the result) as null. */
export const orNull = (x: number | undefined): number | null =>
  x === undefined || Number.isNaN(x) ? null : x;

/** A small stable number of a split value: the value itself when it is an integer, else a hash. */
function splitNumber(split: string): number {
  if (/^-?\d+$/.test(split)) return Math.abs(Number(split));
  let h = 0;
  for (let i = 0; i < split.length; i++) h = (h * 31 + split.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * The colour of a drawn series, stable while the window and the result change: the theme colour
 * `--rde-c<n>` of the series' Y shelf position, moved by its split value; the text colour when the
 * theme has no categorical colours (no stylesheet).
 */
export function seriesColor(
  s: { field: string; split: string | null },
  spec: ViewSpec,
  colors: { text: string; categorical: string[] },
): string {
  const y = Math.max(
    0,
    spec.encodings.y.findIndex((e) => e.field === s.field),
  );
  const n = colors.categorical.length;
  if (n === 0) return colors.text;
  const i = (y + (s.split === null ? 0 : splitNumber(s.split))) % n;
  return colors.categorical[i] || colors.text;
}
