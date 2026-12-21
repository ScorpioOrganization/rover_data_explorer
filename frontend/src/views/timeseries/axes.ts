// Which Y axis a field of a time series is on (ruling R-M3-65): a new field goes to the axis of its
// unit, the chip menu moves it, and an axis that loses its last field leaves no gap.
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import {
  MAX_Y_AXES,
  axisLabel,
  axisOf,
  axisRange,
  readStyle,
  trimLabels,
  trimRanges,
  withStyle,
  type AxisRange,
  type TimeSeriesStyle,
} from "./style";

/** i18n keys of the axis names, by axis. */
export const AXIS_NAME: readonly string[] = [
  i18nKey.t("timeseries.axis.left"),
  i18nKey.t("timeseries.axis.right"),
  i18nKey.t("timeseries.axis.left2"),
  i18nKey.t("timeseries.axis.right2"),
];

/** Every axis a view can have. */
export const ALL_AXES = Array.from({ length: MAX_Y_AXES }, (_, axis) => axis);

/** The axes with a Y field, ascending. */
export function usedAxes(spec: Pick<ViewSpec, "encodings" | "style">): number[] {
  const style = readStyle(spec.style);
  const used = new Set(spec.encodings.y.map((y) => axisOf(style, y.field)));
  return ALL_AXES.filter((axis) => used.has(axis));
}

/** The axes of the Y fields other than `field`. */
function otherAxes(spec: ViewSpec, field: string): Set<number> {
  const style = readStyle(spec.style);
  return new Set(
    spec.encodings.y.filter((y) => y.field !== field).map((y) => axisOf(style, y.field)),
  );
}

/** The spec with `field` on `axis`; the left axis is the default and is not written. */
function withAxis(spec: ViewSpec, field: string, axis: number): ViewSpec {
  const { axes = {} } = readStyle(spec.style);
  if ((axes[field] ?? 0) === axis) return spec;
  const next = { ...axes, [field]: axis };
  if (axis === 0) delete next[field];
  return withStyle(spec, { axes: next });
}

/**
 * The spec with an axis chosen for the Y field `field`, just added: the first axis with a field of its
 * unit, else the next free axis, else the left one. No unit is a unit of its own; an enum shares its
 * axis with nothing, so its labels show.
 */
export function assignAxis(spec: ViewSpec, field: string, ctx: SchemaContext): ViewSpec {
  const style = readStyle(spec.style);
  const unitOf = (f: string) => {
    const info = ctx.field(f);
    // a field the session does not have: its unit is not known
    if (!info) return `missing ${f}`;
    return info.ty === "enum" ? `enum ${f}` : `unit ${info.unit ?? ""}`;
  };
  const unit = unitOf(field);
  const others = spec.encodings.y.map((y) => y.field).filter((f) => f !== field);
  const on = (axis: number) => others.filter((f) => axisOf(style, f) === axis);
  const same = ALL_AXES.find((axis) => on(axis).some((f) => unitOf(f) === unit));
  return withAxis(spec, field, same ?? ALL_AXES.find((axis) => on(axis).length === 0) ?? 0);
}

/** The spec with every Y field placed as if they had been added one after another. */
export function assignAllAxes(spec: ViewSpec, ctx: SchemaContext): ViewSpec {
  const { y } = spec.encodings;
  const upTo = (s: ViewSpec, n: number) => ({
    ...s,
    encodings: { ...s.encodings, y: y.slice(0, n) },
  });
  return y.reduce((s, e, i) => assignAxis(upTo(s, i + 1), e.field, ctx), upTo(spec, 0));
}

/**
 * The axes `field` can be moved to: left and right, and the outer axis of a side when another field
 * keeps the inner one (without it the field would come back to the inner one, keepAxesValid).
 */
export function axisChoices(spec: ViewSpec, field: string): number[] {
  const others = otherAxes(spec, field);
  return ALL_AXES.filter((axis) => axis < 2 || others.has(axis - 2));
}

/**
 * The spec with `field` moved to `axis`, the gap it leaves closed. A field that is alone on its axis
 * takes the label and range along when nothing is on `axis` yet.
 */
export function moveToAxis(spec: ViewSpec, field: string, axis: number): ViewSpec {
  const style = readStyle(spec.style);
  const old = axisOf(style, field);
  const others = otherAxes(spec, field);
  let moved = withAxis(spec, field, axis);
  if (old !== axis && !others.has(old) && !others.has(axis)) {
    // the two axes change places; the one without fields is forgotten below
    const source = (a: number) => (a === axis ? old : a === old ? axis : a);
    moved = withStyle(moved, {
      ...(style.yLabel
        ? { yLabel: trimLabels(ALL_AXES.map((a) => axisLabel(style, source(a)))) }
        : {}),
      ...(style.yRange
        ? { yRange: trimRanges(ALL_AXES.map((a) => axisRange(style, source(a)))) }
        : {}),
    });
  }
  return keepAxesValid(moved);
}

/**
 * The spec with the axes of its Y fields only and without gaps: the outer axis of a side takes the
 * place of an inner one without fields, with its label and range; an axis without fields forgets both
 * (in a view without Y fields the left one keeps them). `spec` itself when nothing changes.
 */
export function keepAxesValid(spec: ViewSpec): ViewSpec {
  const style = readStyle(spec.style);
  const used = new Set(usedAxes(spec));
  /** The axis that ends up on `axis`; null for none. */
  const from = (axis: number): number | null => {
    if (used.size === 0) return axis === 0 ? 0 : null;
    if (axis >= 2) return used.has(axis) && used.has(axis - 2) ? axis : null;
    return used.has(axis) ? axis : used.has(axis + 2) ? axis + 2 : null;
  };
  const sources = ALL_AXES.map(from);
  const patch: Partial<TimeSeriesStyle> = {};
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (style.axes) {
    const axes: Record<string, number> = {};
    for (const { field } of spec.encodings.y) {
      if (field in style.axes) axes[field] = sources.indexOf(axisOf(style, field));
    }
    // compared without the order of the keys
    const keys = Object.keys(style.axes);
    if (keys.length !== Object.keys(axes).length || keys.some((f) => axes[f] !== axisOf(style, f)))
      patch.axes = axes;
  }
  if (style.yLabel) {
    const labels = trimLabels(sources.map((a) => (a === null ? null : axisLabel(style, a))));
    if (!same(labels, trimLabels(style.yLabel))) patch.yLabel = labels;
  }
  if (style.yRange) {
    const ranges = trimRanges(
      sources.map((a): AxisRange => (a === null ? [null, null] : axisRange(style, a))),
    );
    if (!same(ranges, trimRanges(style.yRange))) patch.yRange = ranges;
  }
  return Object.keys(patch).length > 0 ? withStyle(spec, patch) : spec;
}
