// The session list of the server, kept current by the events socket: refetched when an ingest
// finishes and after the socket reconnects (events sent while it was down are lost).
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError, listSessions } from "../../data/api";
import { subscribeIngest, subscribeReconnect } from "../../data/events";
import type { SessionSummary } from "../../model/generated/SessionSummary";
import { useSessionStore } from "../stores/sessionStore";

/** react-query key of the session list. */
export const SESSIONS_QUERY_KEY = ["sessions"] as const;

/** The list again from the server; a running refetch is reused, not cancelled. */
export function refreshSessions(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY }, { cancelRefetch: false });
}

/** The list fetched now (or the running fetch), for decisions that need the current status. */
export function fetchSessions(client: QueryClient): Promise<SessionSummary[]> {
  return client.fetchQuery({ queryKey: SESSIONS_QUERY_KEY, queryFn: listSessions, staleTime: 0 });
}

/**
 * Ends the progress of ingests whose `finished` event was lost: a job the store still sees running
 * that the server no longer lists as ingesting.
 */
function settleLostIngests(list: SessionSummary[]): void {
  const store = useSessionStore.getState();
  for (const s of list) {
    const entry = store.ingest[s.key];
    if (entry && !entry.finished && s.status.type !== "ingesting") {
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
 * The session list; refetched on every IngestEvent Finished, and after a socket reconnect by
 * useIngestFeed.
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
        if (e.type === "finished") void refreshSessions(client);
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
 * runs on the picker and the workspace alike. After a socket reconnect it loads the session list
 * again and ends the progress of ingests whose `finished` event was lost.
 */
export function useIngestFeed(): void {
  const client = useQueryClient();
  useEffect(
    () => subscribeIngest("*", (e, key) => useSessionStore.getState().onIngestEvent(key, e)),
    [],
  );
  useEffect(
    () =>
      subscribeReconnect(() => {
        fetchSessions(client).then(settleLostIngests, () => {
          // the picker shows the error of the list itself
        });
      }),
    [client],
  );
}
