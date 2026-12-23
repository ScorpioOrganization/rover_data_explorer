import { listSessions } from "../../data/api";
import { subscribeIngest, subscribeOpen } from "../../data/events";
import type { SessionSummary } from "../../model/generated/SessionSummary";

/**
 * Time between two requests of the session list while an ingest runs or the last request failed,
 * in ms. The events normally come first; this finds what they cannot tell: an end sent while the
 * socket was not open, also when the socket never opens.
 */
export const LIST_POLL_MS = 3000;

/**
 * Starts an ingest of `key` with `start` (undefined: the job runs already) and waits for its end,
 * which is the first session list asked after the start that does not show the job. The list is
 * asked on `finished`, when the events socket opens and every LIST_POLL_MS, so a list request that
 * fails is made again and is not an error of the ingest. Resolves with the session of that list,
 * undefined when it is not listed any more or `signal` aborted. Rejects only when `start` does.
 */
export async function ingestToEnd(
  key: string,
  signal: AbortSignal,
  start?: () => Promise<unknown>,
): Promise<SessionSummary | undefined> {
  if (signal.aborted) return undefined;
  let end: (s?: SessionSummary) => void = () => {};
  const ended = new Promise<SessionSummary | undefined>((resolve) => (end = resolve));
  const onAbort = () => end();
  signal.addEventListener("abort", onAbort);
  const check = () =>
    listSessions().then(
      (list) => {
        const s = list.find((x) => x.key === key);
        if (s?.status.type !== "ingesting") end(s);
      },
      () => {}, // asked again after LIST_POLL_MS
    );
  let started = start === undefined;
  // a list asked before the server took the job says nothing about its end
  let ask = started;
  const checkOnceStarted = () => {
    if (started) void check();
    else ask = true;
  };
  // subscribed before the request, so nothing on an open socket is missed
  const stop = [
    subscribeIngest(key, (e) => {
      if (e.type === "finished") checkOnceStarted();
    }),
    subscribeOpen(checkOnceStarted),
  ];
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = () => {
    if (!over) timer = setTimeout(() => void check().then(poll), LIST_POLL_MS);
  };
  try {
    await start?.();
    started = true;
    if (ask) void check();
    poll();
    return await ended;
  } finally {
    over = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    for (const f of stop) f();
  }
}
