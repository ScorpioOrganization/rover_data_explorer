// The timeline events of the whole session (GET timeline-events): state bands, counter markers,
// gaps and voxel validity, grouped by lane. Shared by the lanes (react-query runs one request).
import { useQuery } from "@tanstack/react-query";
import type { Table } from "apache-arrow";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useSessionStore } from "../app/stores/sessionStore";
import { useTimeStore } from "../app/stores/timeStore";
import { ApiError, getTimelineEvents } from "../data/api";
import { numberColumn } from "../data/arrow";
import { parseResultMeta } from "../data/resultMeta";
import { asApiError } from "../data/useViewData";
import type { Interval } from "../model/generated/Interval";

export interface TimelineEvent {
  t0: number;
  t1: number;
  label: string;
  value: number | null;
}

export interface TimelineEvents {
  /** Events by lane name (`state:<field>`, `counter:<field>`, ...), in the order of the result. */
  lanes: Map<string, TimelineEvent[]>;
  rows: number;
  /** rde.truncated: the server capped numeric change lanes; rde.total_rows counts them all. */
  truncated: boolean;
  totalRows: number;
}

function textColumn(t: Table, name: string): (string | null)[] {
  const col = t.getChild(name);
  if (!col) throw new Error(`no column ${name}`);
  return Array.from({ length: col.length }, (_, i) => (col.get(i) as string | null) ?? null);
}

/** Groups the rows of an Events layout table by lane. */
export function parseTimelineEvents(t: Table): TimelineEvents {
  const lane = textColumn(t, "lane");
  const label = textColumn(t, "label");
  const t0 = numberColumn(t, "t0_ns");
  const t1 = numberColumn(t, "t1_ns");
  const value = numberColumn(t, "value");
  const lanes = new Map<string, TimelineEvent[]>();
  for (let i = 0; i < t.numRows; i++) {
    const name = lane[i] ?? "";
    let list = lanes.get(name);
    if (!list) lanes.set(name, (list = []));
    const v = value[i] as number;
    list.push({
      t0: t0[i] as number,
      t1: t1[i] as number,
      label: label[i] ?? "",
      value: Number.isNaN(v) ? null : v,
    });
  }
  const meta = parseResultMeta(t);
  return { lanes, rows: t.numRows, truncated: meta.truncated, totalRows: meta.totalRows };
}

/**
 * The timeline events of the open session over the whole session. The query key starts with
 * ["view", key], so a finished re-ingest of the session loads them again (WorkspaceScreen).
 */
export function useTimelineEvents(): {
  data: TimelineEvents | null;
  loading: boolean;
  error: ApiError | null;
} {
  const key = useSessionStore((s) => s.key);
  const session = useTimeStore((s) => s.session);
  const enabled = key !== null && session !== null;
  const query = useQuery({
    queryKey: ["view", key, "@timeline-events", session],
    queryFn: async ({ signal }) =>
      parseTimelineEvents(await getTimelineEvents(key as string, session as Interval, signal)),
    enabled,
  });
  return {
    data: enabled ? (query.data ?? null) : null,
    loading: enabled && query.isFetching,
    error: enabled ? asApiError(query.error) : null,
  };
}

/** Names of the lanes of the loaded timeline events, for TimelineLaneDef.visible(). */
export const useEventLanes = create<{ lanes: ReadonlySet<string> }>()(() => ({
  lanes: new Set<string>(),
}));

/** The timeline events, also kept in useEventLanes; used once, by the timeline. */
export function useTimelineEventsSync(): ReturnType<typeof useTimelineEvents> {
  const result = useTimelineEvents();
  const data = result.data;
  const names = useMemo(() => new Set(data ? data.lanes.keys() : []), [data]);
  useEffect(() => {
    useEventLanes.setState({ lanes: names });
  }, [names]);
  return result;
}
