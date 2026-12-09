// Matched time of conditions: per condition, @keep (the time the conditions keep) and @highlight.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useSessionStore } from "../app/stores/sessionStore";
import type { Condition } from "../model/generated/Condition";
import type { ConditionResult } from "../model/generated/ConditionResult";
import type { Interval } from "../model/generated/Interval";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { ApiError, evaluateConditions } from "./api";
import { asApiError, useViewWindow, useWorkspaceConditions } from "./useViewData";
import { sessionWindow } from "../model/time";

/** Result ids of rde_model::KEEP_ID and HIGHLIGHT_ID. */
export const KEEP_ID = "@keep";
export const HIGHLIGHT_ID = "@highlight";

export interface ConditionIntervals {
  /** Matched intervals per condition id. */
  byId: Record<string, Interval[]>;
  /** @keep: null while nothing is known (no conditions, loading, error). */
  keep: Interval[] | null;
  /** @highlight: null while nothing is known. */
  highlight: Interval[] | null;
  loading: boolean;
  error: ApiError | null;
}

function split(results: ConditionResult[] | undefined) {
  const byId: Record<string, Interval[]> = {};
  let keep: Interval[] | null = null;
  let highlight: Interval[] | null = null;
  for (const r of results ?? []) {
    if (r.id === KEEP_ID) keep = r.intervals;
    else if (r.id === HIGHLIGHT_ID) highlight = r.intervals;
    else byId[r.id] = r.intervals;
  }
  return { byId, keep, highlight };
}

function useIntervals(conditions: Condition[], window: Interval | null): ConditionIntervals {
  const sessionKey = useSessionStore((s) => s.key);
  const enabled = sessionKey !== null && window !== null && conditions.length > 0;
  const query = useQuery({
    queryKey: ["conditions", sessionKey, conditions, window],
    queryFn: ({ signal }) =>
      evaluateConditions(sessionKey as string, { conditions, window: window as Interval }, signal),
    enabled,
    placeholderData: keepPreviousData,
  });
  // placeholderData also applies to a disabled query: without a session, a window or conditions
  // the previous intervals must not stay.
  const data = enabled ? query.data : undefined;
  const parts = useMemo(() => split(data), [data]);
  return {
    ...parts,
    loading: enabled && query.isFetching,
    error: enabled ? asApiError(query.error) : null,
  };
}

/** The enabled workspace conditions over the whole session. */
export function useConditionIntervals(): ConditionIntervals {
  const ctx = useSessionStore((s) => s.ctx);
  const conditions = useWorkspaceConditions(false);
  const window = useMemo(() => (ctx ? sessionWindow(ctx.startNs, ctx.endNs) : null), [ctx]);
  return useIntervals(conditions, window);
}

/**
 * The conditions in effect for a view (enabled workspace conditions unless the view ignores
 * them, then its enabled filters) over the view's window.
 */
export function useViewConditionIntervals(spec: ViewSpec): ConditionIntervals {
  const workspace = useWorkspaceConditions(spec.ignore_workspace_conditions);
  const filters = spec.filters;
  const conditions = useMemo(
    () => [...workspace, ...filters.filter((c) => c.enabled)],
    [workspace, filters],
  );
  return useIntervals(conditions, useViewWindow(spec));
}
