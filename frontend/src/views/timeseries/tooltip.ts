// What the crosshair tooltip shows: per series the previous sample within its topic's hold.
import type { Table } from "apache-arrow";
import { entryOf } from "../../model/fieldRef";
import type { SchemaContext } from "../../model/schemaContext";
import { orNull, seriesOf } from "./series";

export interface SeriesValue {
  series: string;
  v: number | null;
  vMin: number | null;
  vMax: number | null;
}

/** Index of the last element of the ascending `t` that is <= ns, -1 when there is none. */
function lastAtOrBefore(t: number[], ns: number): number {
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((t[mid] as number) <= ns) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * Per series of the result (drawn and tooltip:, in result order) the value of its previous row
 * (t <= ns) when that row is within the hold of the series' topic (ctx.holdS; unbounded for on
 * change topics; at least `bucketNs` when the result is downsampled, 0 otherwise), else null.
 * A later row is never used, and a break row (null value) ends the previous value.
 */
export function valuesAt(
  table: Table,
  ns: number,
  bucketNs: number,
  ctx: SchemaContext,
): SeriesValue[] {
  return seriesOf(table).map((s) => {
    const none = { series: s.name, v: null, vMin: null, vMax: null };
    const i = lastAtOrBefore(s.t, ns);
    if (i < 0) return none;
    const entry = entryOf(s.field);
    const holdS = entry === null ? null : ctx.holdS(entry);
    const holdNs = Math.max(holdS === null ? Infinity : holdS * 1e9, bucketNs);
    if (ns - (s.t[i] as number) > holdNs) return none;
    const v = orNull(s.v[i]);
    if (v === null) return none;
    return { series: s.name, v, vMin: orNull(s.vMin[i]), vMax: orNull(s.vMax[i]) };
  });
}

/** A number with at most 6 significant digits, without trailing zeros. */
export function formatNumber(v: number): string {
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toPrecision(6)));
}

/**
 * The text of a value of `field`: the enum label of an enum value, the number otherwise, with the
 * field's unit. `boolText` gives the text of a Bool value.
 */
export function formatValue(
  v: number,
  field: string,
  ctx: SchemaContext,
  boolText: (b: boolean) => string,
): string {
  const info = ctx.field(field);
  if (info?.ty === "bool") return boolText(v !== 0);
  if (info?.ty === "enum") {
    const label = info.enum_labels?.find(([n]) => n === v)?.[1];
    return label === undefined ? formatNumber(v) : `${label} (${formatNumber(v)})`;
  }
  const unit = info?.unit;
  return unit ? `${formatNumber(v)} ${unit}` : formatNumber(v);
}
