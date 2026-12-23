// The session list of the server, kept current by the events socket: refetched when an ingest
// finishes and when the socket opens (events sent before are lost).
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError, listSessions } from "../../data/api";
import { subscribeIngest, subscribeOpen } from "../../data/events";
import type { SessionSummary } from "../../model/generated/SessionSummary";
import { useSessionStore, type IngestProgress } from "../stores/sessionStore";

/** react-query key of the session list. */
export const SESSIONS_QUERY_KEY = ["sessions"] as const;

/** The list again from the server; a running refetch is reused, not cancelled. */
export function refreshSessions(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY }, { cancelRefetch: false });
}

/** Calls of reloadSessions in the same task share one request (see there). */
const sharedReload = new WeakMap<QueryClient, Promise<SessionSummary[]>>();
/** The newest reloadSessions request per client; only its answer goes into the query cache. */
const latestReload = new WeakMap<QueryClient, Promise<SessionSummary[]>>();

/**
 * The list loaded by a request started now, for what must see the status after an event: the
 * `finished` of an ingest, the open of the socket. A list fetch already running is cancelled, not
 * reused: the server may have answered it before the event (an ingest committed meanwhile), and
 * its late answer would show the old status ("ingesting 99 %" with no actions after `finished`).
 * The new list goes into the query cache, unless a newer reload started meanwhile (two `finished`
 * events within one request time: an older answer landing last would show the old status). Each
 * caller still gets the list of its own request. Calls in the same task (the subscribers of one
 * event) share one request.
 */
export function reloadSessions(client: QueryClient): Promise<SessionSummary[]> {
  const shared = sharedReload.get(client);
  if (shared) return shared;
  void client.cancelQueries({ queryKey: SESSIONS_QUERY_KEY, exact: true });
  const request: Promise<SessionSummary[]> = listSessions().then(
    (list) => {
      if (latestReload.get(client) === request) client.setQueryData(SESSIONS_QUERY_KEY, list);
      return list;
    },
    (e: unknown) => {
      // the cancelled fetch was the first one: without a new one the picker would load forever
      if (client.getQueryData(SESSIONS_QUERY_KEY) === undefined) void refreshSessions(client);
      throw e;
    },
  );
  latestReload.set(client, request);
  sharedReload.set(client, request);
  setTimeout(() => {
    if (sharedReload.get(client) === request) sharedReload.delete(client);
  }, 0);
  return request;
}

/**
 * Ends the progress of ingests whose `finished` event was lost: a job the store still sees running
 * that the server no longer lists as ingesting. `before` is the progress when the list was asked
 * for: a job with an event since then is alive (or new), and the list may be older than it.
 */
function settleLostIngests(list: SessionSummary[], before: Record<string, IngestProgress>): void {
  const store = useSessionStore.getState();
  for (const s of list) {
    const entry = store.ingest[s.key];
    if (entry && entry === before[s.key] && !entry.finished && s.status.type !== "ingesting") {
      store.onIngestEvent(s.key, { type: "finished", ok: s.status.type === "ingested" });
    }
  }
}

function asApiError(e: unknown): ApiError | null {
  if (e === null || e === undefined) return null;
  if (e instanceof ApiError) return e;
  return new ApiError(0, "unknown", e instanceof Error ? e.message : String(e));
}

/**
 * The session list; loaded again (reloadSessions) on every IngestEvent Finished, and when the
 * socket opens by useIngestFeed.
 */
export function useSessions(): {
  sessions: SessionSummary[];
  loading: boolean;
  error: ApiError | null;
} {
  const client = useQueryClient();
  // stale at once (not Infinity like session data): the list changes on the server, and a picker
  // shown again loads it again (events of the time it was hidden did not refresh it)
  const query = useQuery({ queryKey: SESSIONS_QUERY_KEY, queryFn: listSessions, staleTime: 0 });

  useEffect(
    () =>
      subscribeIngest("*", (e) => {
        if (e.type === "finished") {
          reloadSessions(client).catch(() => {
            // the list keeps its last state; the next refetch shows the error
          });
        }
      }),
    [client],
  );

  return {
    sessions: query.data ?? [],
    loading: query.isPending,
    error: asApiError(query.error),
  };
}

/**
 * Feeds every ingest event of the socket into the session store; mounted once by the shell, so it
 * runs on the picker and the workspace alike. Each time the socket opens, also the first time, it
 * loads the session list again and ends the progress of ingests whose `finished` event was lost.
 */
export function useIngestFeed(): void {
  const client = useQueryClient();
  useEffect(
    () => subscribeIngest("*", (e, key) => useSessionStore.getState().onIngestEvent(key, e)),
    [],
  );
  useEffect(
    () =>
      subscribeOpen(() => {
        const before = useSessionStore.getState().ingest;
        reloadSessions(client).then(
          (list) => settleLostIngests(list, before),
          () => {
            // the picker shows the error of the list itself
          },
        );
      }),
    [client],
  );
}
