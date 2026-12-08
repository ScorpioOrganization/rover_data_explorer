// Availability lane: one row per topic used by an open view, filled where the topic has data.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { errorText } from "../../app/ui";
import { getAvailability } from "../../data/api";
import { numberColumn } from "../../data/arrow";
import { asApiError } from "../../data/useViewData";
import type { Interval } from "../../model/generated/Interval";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { specEntries } from "../../model/viewSpec";
import type { LaneProps } from "../lanes";

/** Height of one topic row in px. */
export const AVAILABILITY_ROW_PX = 12;
/** One bin per this many px of axis width. */
const PX_PER_BIN = 2;
/** At most this many bins per topic. */
const MAX_BINS = 2000;
/** The width is rounded down to this step before the bins are counted, so a resize by a few px
 * does not load the lane again. */
const WIDTH_STEP_PX = 50;
/** Covered shares are drawn in steps of this size (rounded up), so equal neighbours merge. */
const LEVEL_STEP = 0.25;

/** Entries of the fields of every open view (specEntries), first seen first, known topics only. */
export function openViewEntries(
  views: Record<string, ViewSpec>,
  ctx: SchemaContext | null,
): string[] {
  const out: string[] = [];
  for (const spec of Object.values(views)) {
    for (const entry of specEntries(spec)) {
      if (!out.includes(entry) && ctx?.topic(entry)) out.push(entry);
    }
  }
  return out;
}

/** Entries of the availability lane now (for its visible() and height). */
export function currentAvailabilityEntries(): string[] {
  return openViewEntries(useWorkspaceStore.getState().views, useSessionStore.getState().ctx);
}

/** Bins for an axis of `width` px: width / 2, at least 1, at most 2000. */
export function availabilityBins(width: number): number {
  const rounded = Math.max(WIDTH_STEP_PX, Math.floor(width / WIDTH_STEP_PX) * WIDTH_STEP_PX);
  return Math.min(MAX_BINS, Math.max(1, Math.floor(rounded / PX_PER_BIN)));
}

/** Runs of bins with the same drawn level; bins with nothing covered are left out (gaps). */
function runs(covered: Float64Array): { first: number; last: number; level: number }[] {
  const out: { first: number; last: number; level: number }[] = [];
  for (let b = 0; b < covered.length; b++) {
    const c = covered[b] as number;
    const level = c > 0 ? Math.min(1, Math.ceil(c / LEVEL_STEP) * LEVEL_STEP) : 0;
    const prev = out[out.length - 1];
    if (level === 0) continue;
    if (prev && prev.last === b - 1 && prev.level === level) prev.last = b;
    else out.push({ first: b, last: b, level });
  }
  return out;
}

export function AvailabilityLane(p: LaneProps) {
  const key = useSessionStore((s) => s.key);
  const ctx = useSessionStore((s) => s.ctx);
  const views = useWorkspaceStore((s) => s.views);
  const session = useTimeStore((s) => s.session);
  const entries = useMemo(() => openViewEntries(views, ctx), [views, ctx]);
  const bins = availabilityBins(p.width);
  const enabled = key !== null && session !== null && entries.length > 0;
  // ["view", key, ...]: a finished re-ingest of the session loads it again (WorkspaceScreen)
  const query = useQuery({
    queryKey: ["view", key, "@availability", entries, session, bins],
    // the bin count travels with the answer: a previous answer kept while the next loads
    // (keepPreviousData) is drawn with its own bins
    queryFn: async ({ signal }) => ({
      bins,
      table: await getAvailability(key as string, entries, session as Interval, bins, signal),
    }),
    enabled,
    placeholderData: keepPreviousData,
  });
  const answer = enabled ? (query.data ?? null) : null;
  const error = enabled ? asApiError(query.error) : null;

  // covered share per entry and bin, over the bins requested (a bin missing from the answer is
  // a gap)
  const rows = useMemo(() => {
    const out = new Map<string, Float64Array>();
    if (!answer) return { bins: 0, out };
    const { table, bins: n } = answer;
    const entryCol = table.getChild("entry");
    const bin = numberColumn(table, "bin");
    const covered = numberColumn(table, "covered");
    for (let i = 0; i < table.numRows; i++) {
      const b = bin[i] as number;
      if (!(b >= 0 && b < n)) continue;
      const entry = String(entryCol?.get(i) ?? "");
      let list = out.get(entry);
      if (!list) out.set(entry, (list = new Float64Array(n)));
      const c = covered[i] as number;
      list[b] = Number.isNaN(c) ? 0 : c;
    }
    return { bins: n, out };
  }, [answer]);

  if (!session) return null;
  const binNs = rows.bins > 0 ? (session.t1_ns - session.t0_ns) / rows.bins : 0;
  const xOf = (b: number) => p.scale.x(session.t0_ns + b * binNs);
  return (
    <g className="rde-timeline-availability">
      {entries.map((entry, i) => {
        const covered = rows.out.get(entry);
        return (
          <g
            key={entry}
            data-testid={`availability-row-${entry}`}
            transform={`translate(0, ${i * AVAILABILITY_ROW_PX})`}
          >
            <rect
              className="rde-timeline-row-bg"
              x={0}
              y={1}
              width={p.width}
              height={AVAILABILITY_ROW_PX - 2}
            />
            {covered &&
              runs(covered).map((r) => (
                <rect
                  key={r.first}
                  className="rde-timeline-covered"
                  data-bins={`${r.first}-${r.last}`}
                  x={xOf(r.first)}
                  y={1}
                  width={Math.max(0.5, xOf(r.last + 1) - xOf(r.first))}
                  height={AVAILABILITY_ROW_PX - 2}
                  fillOpacity={r.level}
                />
              ))}
            <text className="rde-timeline-row-label" x={2} y={AVAILABILITY_ROW_PX / 2}>
              {entry}
            </text>
          </g>
        );
      })}
      {error && (
        <text className="rde-timeline-lane-error" x={p.width / 2} y={p.height / 2}>
          {errorText(error)}
        </text>
      )}
    </g>
  );
}
