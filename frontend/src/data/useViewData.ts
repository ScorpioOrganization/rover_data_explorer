// Data of one view: the query of its spec over its window, through react-query.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { Table } from "apache-arrow";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { useSessionStore } from "../app/stores/sessionStore";
import { useTimeStore } from "../app/stores/timeStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import type { Condition } from "../model/generated/Condition";
import type { Interval } from "../model/generated/Interval";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { encodingEntries } from "../model/viewSpec";
import { ApiError, queryView } from "./api";
import { parseResultMeta, type ResultMeta } from "./resultMeta";

/**
 * Size of the plot area of a view in CSS pixels; the width drives downsampling. Null while it is
 * not measured: nothing is queried then (a query with a guessed width would be thrown away).
 */
export const ViewSizeContext = createContext<{ width: number; height: number } | null>({
  width: 800,
  height: 400,
});

/** Window changes reach the queries after this long without another change. */
export const WINDOW_DEBOUNCE_MS = 150;
/** pixel_width is the view width rounded up to this step, so small resizes do not refetch. */
const WIDTH_STEP_PX = 50;
/** pixel_width limits of the server (QueryRequest::validate). */
const MAX_PIXEL_WIDTH = 10_000;

/** The time a view shows: its pinned interval, else the global window. */
export function effectiveWindow(spec: ViewSpec, global: Interval): Interval {
  return spec.time.scope === "pinned" ? { t0_ns: spec.time.t0_ns, t1_ns: spec.time.t1_ns } : global;
}

/** `w`, changing only after WINDOW_DEBOUNCE_MS without a change (the first value at once). */
export function useDebouncedWindow(w: Interval | null): Interval | null {
  const t0 = w?.t0_ns ?? null;
  const t1 = w?.t1_ns ?? null;
  const [debounced, setDebounced] = useState<Interval | null>(w);
  useEffect(() => {
    const id = setTimeout(() => {
      setDebounced((prev) => {
        if (t0 === null || t1 === null) return null;
        return prev && prev.t0_ns === t0 && prev.t1_ns === t1 ? prev : { t0_ns: t0, t1_ns: t1 };
      });
    }, WINDOW_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [t0, t1]);
  return debounced;
}

/** The view's window (pinned or the global one), debounced. */
export function useViewWindow(spec: ViewSpec): Interval | null {
  const global = useTimeStore((s) => s.window);
  const w = global ? effectiveWindow(spec, global) : null;
  return useDebouncedWindow(w);
}

/** The enabled workspace conditions, or none when the view ignores them. */
export function useWorkspaceConditions(ignore: boolean): Condition[] {
  const all = useWorkspaceStore((s) => s.conditions);
  return useMemo(() => (ignore ? [] : all.filter((c) => c.enabled)), [all, ignore]);
}

/** Any error of a query as an ApiError (code "unknown" for errors of the client side). */
export function asApiError(e: unknown): ApiError | null {
  if (e === null || e === undefined) return null;
  if (e instanceof ApiError) return e;
  return new ApiError(0, "unknown", e instanceof Error ? e.message : String(e));
}

function pixelWidth(width: number): number {
  const rounded = Math.ceil(width / WIDTH_STEP_PX) * WIDTH_STEP_PX;
  return Math.min(MAX_PIXEL_WIDTH, Math.max(WIDTH_STEP_PX, rounded));
}

/**
 * Queries the data of a view. The query key holds the session, the spec without title and style
 * (they do not change the data), the window (debounced 150 ms), the conditions sent and the width
 * rounded up to 50 px. The previous result stays while the next loads. A view whose encodings name
 * no field of a topic (empty, or Time alone) is not queried, nor one whose size is not known yet.
 */
export function useViewData(spec: ViewSpec): {
  table: Table | null;
  meta: ResultMeta | null;
  /** The window the query asks for (debounced); while loading, the table can be of an older one. */
  window: Interval | null;
  loading: boolean;
  error: ApiError | null;
} {
  const sessionKey = useSessionStore((s) => s.key);
  const window = useViewWindow(spec);
  const conditions = useWorkspaceConditions(spec.ignore_workspace_conditions);
  const size = useContext(ViewSizeContext);
  const width = size ? pixelWidth(size.width) : null;
  const hasField = encodingEntries(spec).length > 0;

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { title, style, ...dataSpec } = spec;
  const enabled = sessionKey !== null && window !== null && width !== null && hasField;
  const query = useQuery({
    queryKey: ["view", sessionKey, dataSpec, window, conditions, width],
    queryFn: ({ signal }) =>
      queryView(
        sessionKey as string,
        { view: spec, window: window as Interval, pixel_width: width as number, conditions },
        signal,
      ),
    enabled,
    placeholderData: keepPreviousData,
  });

  // react-query applies placeholderData to disabled queries too: a view that lost its last field,
  // or whose session closed, must not keep showing the previous result.
  const table = enabled ? (query.data ?? null) : null;
  const meta = useMemo(() => (table ? parseResultMeta(table) : null), [table]);
  // one object per error, so it can be a dependency of an effect
  const error = useMemo(() => asApiError(query.error), [query.error]);
  return {
    table,
    meta,
    window,
    loading: enabled && query.isFetching,
    error: enabled ? error : null,
  };
}
