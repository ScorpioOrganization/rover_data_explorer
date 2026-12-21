// The series of a time series result (interfaces.md "Query result layouts"): rows `series`,
// `t_ns`, `v`, `v_min`, `v_max`, grouped by series. Series names are "<field>",
// "<field>|<split value>" or "tooltip:<field>"; a row with a null `v` is a break of the line.
import type { Table } from "apache-arrow";
import { numberColumn } from "../../data/arrow";
import i18n from "../../i18n";
import { entryOf } from "../../model/fieldRef";
import type { Interval } from "../../model/generated/Interval";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";

/** Prefix of the undrawn series of the Tooltip shelf. */
export const TOOLTIP_PREFIX = "tooltip:";

/** The split value the server gives samples without a value of the split field. */
const NULL_SPLIT = "__null__";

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
 * The drawn series (not tooltip) in Y shelf order: for each Y field its series in result order.
 * Colours follow this order. A series of a field that has left Y (the result on screen is older than
 * the edit) is not drawn: its axis is forgotten already.
 */
export function drawnSeries(all: Series[], spec: Pick<ViewSpec, "encodings">): Series[] {
  const drawn = all.filter((s) => !s.tooltip);
  const out: Series[] = [];
  for (const y of spec.encodings.y) {
    for (const s of drawn) if (s.field === y.field && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * The rows of a series inside the window `w`, its line cut at the window edges. The server sends the
 * sample next to each edge so that a slow line crosses it; drawn as it is, a spike just outside the
 * window would widen the Y axis. Such a sample is replaced by the value of the line at the edge:
 * held (`step`) or interpolated. Where the line breaks before the edge nothing is added.
 */
export function cutToWindow(s: Series, w: Interval, step: boolean): Series {
  const n = s.t.length;
  const time = (i: number) => s.t[i] as number;
  let first = 0;
  while (first < n && time(first) < w.t0_ns) first++;
  let end = first;
  while (end < n && time(end) < w.t1_ns) end++;
  if (first === 0 && end === n) return s;

  const inside = (a: number[]) => a.slice(first, end);
  const out: Series = {
    ...s,
    t: inside(s.t),
    v: inside(s.v),
    vMin: inside(s.vMin),
    vMax: inside(s.vMax),
  };
  /** The line between rows i and i + 1 at `ns`; null when one is missing or a break. */
  const at = (i: number, ns: number) => {
    const j = i + 1;
    if (i < 0 || j >= n || Number.isNaN(s.v[i]) || Number.isNaN(s.v[j])) return null;
    const f = step || time(j) === time(i) ? 0 : (ns - time(i)) / (time(j) - time(i));
    const mix = (a: number[]) => (a[i] as number) + ((a[j] as number) - (a[i] as number)) * f;
    return { t: ns, v: mix(s.v), vMin: mix(s.vMin), vMax: mix(s.vMax) };
  };
  const left = at(first - 1, w.t0_ns);
  const right = at(end - 1, w.t1_ns);
  if (left && out.t[0] !== w.t0_ns) {
    out.t.unshift(left.t);
    out.v.unshift(left.v);
    out.vMin.unshift(left.vMin);
    out.vMax.unshift(left.vMax);
  }
  if (right) {
    out.t.push(right.t);
    out.v.push(right.v);
    out.vMin.push(right.vMin);
    out.vMax.push(right.vMax);
  }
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
  if (s.split === null) return base;
  return `${base} | ${s.split === NULL_SPLIT ? i18n.t("timeseries.split.null") : s.split}`;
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

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/**
 * The colour of a drawn series, stable while the window and the result change: the theme colour
 * `--rde-c<n>` of its Y shelf position and its split value. The Y fields take turns, so two fields
 * with the same split values 0, 1, 2 .. share no colour before the palette is used up, and one
 * field split in as many values as the palette has colours uses them all. The text
 * colour when the theme has no categorical colours (no stylesheet).
 */
export function seriesColor(
  s: { field: string; split: string | null },
  spec: Pick<ViewSpec, "encodings">,
  colors: { text: string; categorical: string[] },
): string {
  const y = Math.max(
    0,
    spec.encodings.y.findIndex((e) => e.field === s.field),
  );
  const n = colors.categorical.length;
  if (n === 0) return colors.text;
  const turn = Math.max(1, spec.encodings.y.length);
  const split = s.split === null ? 0 : splitNumber(s.split);
  // after `period` split values the turns come back to the same colours: shift them by one
  const period = n / gcd(turn, n);
  const i = (y + split * turn + Math.floor(split / period)) % n;
  return colors.categorical[i] || colors.text;
}
