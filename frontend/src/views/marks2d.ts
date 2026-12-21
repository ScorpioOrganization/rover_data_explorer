// The marks of the 2D views, for the Mark list and Show me of the inspector. Each view kind lists
// its marks in its register.ts; Heatmap is in two of them (map2d and scatter).
import { keepAlignValid } from "../builder/shelfLogic";
import { i18nKey } from "../i18n/keys";
import { entryOf, isTime } from "../model/fieldRef";
import type { Bin } from "../model/generated/Bin";
import type { Encoding } from "../model/generated/Encoding";
import type { Encodings } from "../model/generated/Encodings";
import type { ViewKind } from "../model/generated/ViewKind";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import { accepts as barAccepts, isBarX } from "./bar/defaults";
import { hasValue, isCategorical, isNumeric, niceWidth } from "./common2d";
import { accepts as histogramAccepts } from "./histogram/defaults";
import { accepts as scatterAccepts, isDrawable } from "./scatter/defaults";
import { accepts as summaryAccepts } from "./summary/defaults";
import type { MarkDef } from "./types";

/** Cell size of a new heatmap of positions, in metres. */
export const CELL_M = 2;
/** Bin of Time of a new heatmap or bar chart: one minute. */
const TIME_BIN: Bin = { time_ns: 60e9 };
/** The bins of a plain number: the range in this many parts, like the server's automatic width. */
const RANGE_PARTS = 20;

const NO_ENCODINGS: Encodings = {
  x: null,
  y: [],
  color: null,
  size: null,
  split: null,
  tooltip: [],
};

type Takes = (field: string, ctx: SchemaContext) => boolean;

/** `e` when the shelf takes its field, else null. */
const fit = (e: Encoding | null | undefined, takes: Takes, ctx: SchemaContext) =>
  e && takes(e.field, ctx) ? e : null;

const withBin = (e: Encoding | null, bin: Bin | null) => e && { ...e, bin };
const timeBin = (e: Encoding | null) =>
  e && isTime(e.field) ? { ...e, bin: e.bin ?? TIME_BIN } : e;

/** `from` as a view of `kind`; the style of another kind means nothing there. */
function as(
  from: ViewSpec,
  kind: ViewKind,
  encodings: Partial<Encodings>,
  ctx: SchemaContext,
  base?: string | null,
): ViewSpec {
  const spec: ViewSpec = {
    ...from,
    kind,
    encodings: { ...NO_ENCODINGS, ...encodings },
    style: from.kind === kind ? (from.style ?? {}) : {},
  };
  if (base != null) {
    // a method and a tolerance the user chose stay
    spec.align = { ...(from.align ?? { method: "nearest", tolerance_s: null }), base };
  }
  return keepAlignValid(spec, ctx);
}

/** True when X and the only Y are the position of one topic. */
function onPositions(e: Encodings, ctx: SchemaContext): boolean {
  const [y] = e.y;
  if (!e.x || !y || e.y.length !== 1) return false;
  return (
    ctx.field(e.x.field)?.role === "position_x" &&
    ctx.field(y.field)?.role === "position_y" &&
    entryOf(e.x.field) === entryOf(y.field)
  );
}

/** The fields of `e` a map draws. A map has no Size and no Split. */
function mapFields(e: Encodings, ctx: SchemaContext) {
  return {
    x: fit(e.x, isNumeric, ctx),
    y: e.y.filter((y) => isNumeric(y.field, ctx)).slice(0, 1),
    color: fit(e.color, isDrawable, ctx),
    tooltip: e.tooltip.filter((t) => hasValue(t.field, ctx)),
  };
}

/** The fields of `e` a scatter draws. */
function scatterFields(e: Encodings, ctx: SchemaContext) {
  return {
    x: fit(e.x, isDrawable, ctx),
    y: e.y.filter((y) => isDrawable(y.field, ctx)).slice(0, 1),
    color: fit(e.color, isDrawable, ctx),
    size: fit(e.size, isNumeric, ctx),
    split: fit(e.split, isCategorical, ctx),
    tooltip: e.tooltip.filter((t) => hasValue(t.field, ctx)),
  };
}

const mean = (e: Encoding | null) => e && { ...e, aggregate: e.aggregate ?? "mean" };
const single = (e: Encoding | null) => e && { ...e, aggregate: null };

/** A bin for a number field from the range of its values; null when the range is not known. */
function rangeBin(e: Encoding | null | undefined, ctx: SchemaContext): Bin | null {
  const info = e && isNumeric(e.field, ctx) ? ctx.field(e.field) : undefined;
  const range = (info?.max ?? NaN) - (info?.min ?? NaN);
  return range > 0 ? { width: niceWidth(range / RANGE_PARTS) } : null;
}

/**
 * The bins of a heatmap that is no map: Time by the minute, the other axis automatic. Without Time
 * the bins that are there; with none, X (else Y) gets some, as a scatter needs one to draw cells.
 */
function cellAxes(x: Encoding | null, ys: Encoding[], ctx: SchemaContext) {
  const [y = null] = ys;
  const axes = (a: Encoding | null, b: Encoding | null) => ({ x: a, y: b ? [b] : [] });
  if ((x && isTime(x.field)) || (y && isTime(y.field))) {
    const other = (e: Encoding | null) => (e && isTime(e.field) ? timeBin(e) : withBin(e, null));
    return axes(other(x), other(y));
  }
  if (x?.bin || y?.bin) return axes(x, y);
  const onX = rangeBin(x, ctx);
  return onX ? axes(withBin(x, onX), y) : axes(x, withBin(y, rangeBin(y, ctx)));
}

export const scatterMark: MarkDef = {
  id: "scatter",
  label: i18nKey.t("marks2d.scatter"),
  icon: "scatter",
  accepts: scatterAccepts,
  apply(from, ctx) {
    const e = scatterFields(from.encodings, ctx);
    const y = e.y.map((enc) => ({ ...enc, aggregate: null, bin: null }));
    return as(from, "scatter", { ...e, x: withBin(e.x, null), y, color: single(e.color) }, ctx);
  },
};

export const heatmapMark: MarkDef = {
  id: "heatmap",
  label: i18nKey.t("marks2d.heatmap"),
  icon: "heatmap",
  accepts(e, ctx) {
    const color = e.color?.field;
    // the mean of state codes says nothing
    if (color === undefined || !hasValue(color, ctx) || ctx.field(color)?.ty === "enum") {
      return false;
    }
    if (onPositions(e, ctx)) return true;
    const times = [e.x, ...e.y].filter((enc) => enc && isTime(enc.field)).length;
    return scatterAccepts(e, ctx) && times === 1;
  },
  apply(from, ctx) {
    const old = from.encodings;
    // a map stays a map, also with numbers that are no positions (its shelves take them)
    if (from.kind === "map2d" || onPositions(old, ctx)) {
      const e = mapFields(old, ctx);
      const bin = { width: CELL_M };
      const y = e.y.map((enc) => ({ ...enc, bin }));
      const base = entryOf(e.color?.field ?? "") ?? entryOf(e.x?.field ?? "");
      return as(from, "map2d", { ...e, x: withBin(e.x, bin), y, color: mean(e.color) }, ctx, base);
    }
    const e = scatterFields(old, ctx);
    return as(from, "scatter", { ...e, ...cellAxes(e.x, e.y, ctx), color: mean(e.color) }, ctx);
  },
};

export const pathMark: MarkDef = {
  id: "path",
  label: i18nKey.t("marks2d.path"),
  icon: "path",
  accepts: onPositions,
  apply(from, ctx) {
    const e = mapFields(from.encodings, ctx);
    const y = e.y.map((enc) => ({ ...enc, bin: null }));
    const base = entryOf(e.x?.field ?? "");
    return as(from, "map2d", { ...e, x: withBin(e.x, null), y, color: single(e.color) }, ctx, base);
  },
};

export const barMark: MarkDef = {
  id: "bar",
  label: i18nKey.t("marks2d.bar"),
  icon: "bar",
  accepts: barAccepts,
  apply(from, ctx) {
    const e = from.encodings;
    const y = e.y
      .filter((enc) => hasValue(enc.field, ctx))
      .map((enc) =>
        isNumeric(enc.field, ctx) ? { ...enc, aggregate: enc.aggregate ?? "mean" } : enc,
      )
      .map((enc) => ({ ...enc, bin: null }));
    const encodings = {
      x: timeBin(fit(e.x, isBarX, ctx)),
      y,
      split: fit(e.split, isCategorical, ctx),
      tooltip: e.tooltip.filter((t) => hasValue(t.field, ctx)),
    };
    return as(from, "bar", encodings, ctx);
  },
};

export const histogramMark: MarkDef = {
  id: "histogram",
  label: i18nKey.t("marks2d.histogram"),
  icon: "histogram",
  accepts: histogramAccepts,
  apply: (from, ctx) => as(from, "histogram", { x: fit(from.encodings.x, hasValue, ctx) }, ctx),
};

export const summaryMark: MarkDef = {
  id: "summary",
  label: i18nKey.t("marks2d.summary"),
  icon: "summary",
  accepts: summaryAccepts,
  apply(from, ctx) {
    const y = from.encodings.y
      .filter((e) => !isTime(e.field))
      .map((e) => ({
        ...e,
        bin: null,
        // the aggregate of a bar would leave one figure on the tile
        aggregate: from.kind === "summary" ? e.aggregate : null,
      }));
    return as(from, "summary", { y }, ctx);
  },
};
