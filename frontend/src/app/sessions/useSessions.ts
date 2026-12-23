// The session list of the server, kept current by the events socket: refetched when an ingest
// finishes, when the socket opens (events sent before are lost), and every LIST_POLL_MS while an
// ingest runs or the last load failed.
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError, listSessions } from "../../data/api";
import { subscribeIngest, subscribeOpen } from "../../data/events";
import type { SessionSummary } from "../../model/generated/SessionSummary";
import { useSessionStore, type IngestProgress } from "../stores/sessionStore";
import { LIST_POLL_MS } from "./ingestToEnd";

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
/** Clients whose newest reload failed: the list may be older than the event it was asked for. */
const reloadFailed = new WeakSet<QueryClient>();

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
  const cutsFetch = client.getQueryState(SESSIONS_QUERY_KEY)?.fetchStatus === "fetching";
  void client.cancelQueries({ queryKey: SESSIONS_QUERY_KEY, exact: true });
  const request: Promise<SessionSummary[]> = listSessions().then(
    (list) => {
      if (latestReload.get(client) === request) {
        reloadFailed.delete(client);
        client.setQueryData(SESSIONS_QUERY_KEY, list);
      }
      return list;
    },
    (e: unknown) => {
      if (latestReload.get(client) === request) reloadFailed.add(client);
      // the fetch cancelled above is made again: a first one would leave the picker loading forever
      if (cutsFetch) void refreshSessions(client);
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
 * that the server no longer lists as ingesting, or at all. `before` is the progress when the list
 * was asked for: a job with an event since then is alive (or new), and the list may be older than
 * it.
 */
function settleLostIngests(list: SessionSummary[], before: Record<string, IngestProgress>): void {
  const store = useSessionStore.getState();
  const status = new Map(list.map((s) => [s.key, s.status.type]));
  for (const [key, entry] of Object.entries(store.ingest)) {
    if (entry === before[key] && !entry.finished && status.get(key) !== "ingesting") {
      store.onIngestEvent(key, { type: "finished", ok: status.get(key) === "ingested" });
    }
  }
}

/** Loads the list again and ends the progress of ingests whose `finished` event was lost. */
async function reloadAndSettle(client: QueryClient): Promise<void> {
  const before = useSessionStore.getState().ingest;
  try {
    settleLostIngests(await reloadSessions(client), before);
  } catch {
    // asked again by the poll of useIngestFeed
  }
}

/**
 * Whether the list must be asked again without an event: an ingest runs (the socket may not be
 * open for its end), or the last load failed. Not while a fetch of the list runs, retries included.
 */
function needsPoll(client: QueryClient): boolean {
  const state = client.getQueryState<SessionSummary[]>(SESSIONS_QUERY_KEY);
  if (state && state.fetchStatus !== "idle") return false;
  return (
    reloadFailed.has(client) ||
    state?.status === "error" ||
    (state?.data ?? []).some((s) => s.status.type === "ingesting") ||
    Object.values(useSessionStore.getState().ingest).some((p) => !p.finished)
  );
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
            // the list keeps its last state; the poll of useIngestFeed asks again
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
 * loads the session list again and ends the progress of ingests whose `finished` event was lost;
 * so it does every LIST_POLL_MS while needsPoll.
 */
export function useIngestFeed(): void {
  const client = useQueryClient();
  useEffect(
    () => subscribeIngest("*", (e, key) => useSessionStore.getState().onIngestEvent(key, e)),
    [],
  );
  useEffect(() => subscribeOpen(() => void reloadAndSettle(client)), [client]);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => {
      timer = setTimeout(() => {
        const asked = needsPoll(client) ? reloadAndSettle(client) : Promise.resolve();
        void asked.then(() => stopped || poll());
      }, LIST_POLL_MS);
    };
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [client]);
}
