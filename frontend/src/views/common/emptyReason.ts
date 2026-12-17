// Why a view shows nothing, and the fixes the empty state offers (docs/ui/README.md "Empty and
// error states").
import type { ApiError } from "../../data/api";
import type { ResultMeta } from "../../data/resultMeta";
import type { Encoding } from "../../model/generated/Encoding";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { entryOf, isTime } from "../../model/fieldRef";
import type { SchemaContext } from "../../model/schemaContext";
import { defaultBaseEntry, encodingEntries } from "../../model/viewSpec";

export type EmptyReason =
  /** Hint "Drag fields from the data tree onto X, Y, Color". */
  | { kind: "no_fields" }
  /** Fix: remove the fields of the missing topics. */
  | { kind: "topic_missing"; entries: string[] }
  /** The topics have no records in this session; no fix. */
  | { kind: "topic_empty"; entries: string[] }
  /** Fix: show the whole session. */
  | { kind: "no_data" }
  /** Fix: ignore the workspace conditions for this view. */
  | { kind: "all_excluded" }
  /** Fix: reset the tolerance, or match the nearest sample. Partial: a banner above the chart. */
  | { kind: "tolerance_too_small"; series: string[]; partial: boolean }
  /** Text errorText(error); fix: retry. */
  | { kind: "error"; error: ApiError };

/** The series of a spec for the unmatched check: its Y fields, else its other topic fields. */
function seriesOf(spec: ViewSpec): string[] {
  const e = spec.encodings;
  const y = e.y.map((enc) => enc.field).filter((f) => !isTime(f));
  if (y.length > 0) return y;
  const rest: (Encoding | null)[] = [e.x, e.color, e.size, e.split, ...e.tooltip];
  return rest.flatMap((enc) => (enc && !isTime(enc.field) ? [enc.field] : []));
}

/**
 * Why the view is empty, in this order: error, no fields, topic missing (of an encoding; a filter
 * on a missing topic fails alone, which the header marker says), topic empty (every topic of the
 * encodings has count 0), no data in the window, all excluded by conditions, tolerance too
 * small (some series unmatched; partial when other series have rows). Null when the view has data,
 * or while its first result is loading. `rows` is the number of rows of the result.
 */
export function emptyReason(
  spec: ViewSpec,
  ctx: SchemaContext,
  meta: ResultMeta | null,
  rows: number,
  error: ApiError | null,
): EmptyReason | null {
  if (error) return { kind: "error", error };
  const entries = encodingEntries(spec);
  if (entries.length === 0) return { kind: "no_fields" };
  const missing = entries.filter((entry) => ctx.topic(entry) === undefined);
  if (missing.length > 0) return { kind: "topic_missing", entries: missing };
  if (entries.every((entry) => ctx.topic(entry)?.count === 0)) {
    return { kind: "topic_empty", entries };
  }
  if (!meta) return null;
  if (meta.rowsInWindow === 0) return { kind: "no_data" };
  if (meta.rowsAfterConditions === 0) return { kind: "all_excluded" };
  if (meta.unmatchedSeries.length > 0) {
    const series = meta.unmatchedSeries;
    const partial = rows > 0 && seriesOf(spec).some((s) => !series.includes(s));
    return { kind: "tolerance_too_small", series, partial };
  }
  return null;
}

/**
 * The fix of tolerance_too_small: a custom tolerance goes back to the default (null); with the
 * default tolerance the method becomes nearest (on the default base when the view has no align).
 */
export function fixTolerance(spec: ViewSpec, ctx: SchemaContext): ViewSpec {
  if (spec.align && spec.align.tolerance_s !== null) {
    return { ...spec, align: { ...spec.align, tolerance_s: null } };
  }
  const base = spec.align?.base ?? defaultBaseEntry(spec, ctx.schema);
  if (base === null) return spec;
  return { ...spec, align: { base, method: "nearest", tolerance_s: null } };
}

/** The fix of topic_missing: the spec without encodings, filters and align of missing topics. */
export function removeMissingTopics(spec: ViewSpec, ctx: SchemaContext): ViewSpec {
  const known = (field: string) => {
    const entry = entryOf(field);
    return entry === null || ctx.topic(entry) !== undefined;
  };
  const keep = (enc: Encoding | null) => (enc && known(enc.field) ? enc : null);
  const e = spec.encodings;
  return {
    ...spec,
    encodings: {
      x: keep(e.x),
      y: e.y.filter((enc) => known(enc.field)),
      color: keep(e.color),
      size: keep(e.size),
      split: keep(e.split),
      tooltip: e.tooltip.filter((enc) => known(enc.field)),
    },
    filters: spec.filters.filter((c) =>
      c.expr.type === "compare" ? known(c.expr.field) : known(c.expr.x) && known(c.expr.y),
    ),
    align: spec.align && ctx.topic(spec.align.base) !== undefined ? spec.align : null,
  };
}
