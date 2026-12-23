import { listSessions } from "../../data/api";
import { subscribeIngest, subscribeOpen } from "../../data/events";

/**
 * Starts an ingest of `key` with `start` (undefined: the job runs already) and resolves when the
 * job is over or `signal` aborts. The end is the `finished` event or, when that was sent while the
 * events socket was not open, the first session list after the open that does not show the job.
 * Rejects when `start` does.
 */
export async function ingestToEnd(
  key: string,
  signal: AbortSignal,
  start?: () => Promise<unknown>,
): Promise<void> {
  let end = () => {};
  const ended = new Promise<void>((resolve) => (end = resolve));
  signal.addEventListener("abort", end);
  const endWhenOver = async () => {
    const s = (await listSessions()).find((x) => x.key === key);
    if (s?.status.type !== "ingesting") end();
  };
  let started = start === undefined;
  // a list asked before the server took the job says nothing about its end
  let ask = started;
  const stop = [
    // subscribed before the request, so the end of the job is not missed on an open socket
    subscribeIngest(key, (e) => {
      if (e.type === "finished") end();
    }),
    subscribeOpen(() => {
      if (started)
        endWhenOver().catch(() => {}); // on an error the next open asks again
      else ask = true;
    }),
  ];
  try {
    await start?.();
    started = true;
    if (ask) await endWhenOver();
    await ended;
  } finally {
    signal.removeEventListener("abort", end);
    for (const f of stop) f();
  }
}
