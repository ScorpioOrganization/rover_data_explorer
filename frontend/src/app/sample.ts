// The synthetic sample session (SessionSummary.is_sample) and the tour that runs in it.
import { create } from "zustand";
import { listSessions, startIngest } from "../data/api";
import { subscribeIngest, subscribeReconnect } from "../data/events";
import { useHelpStore } from "../help/store";
import i18n from "../i18n";
import type { SessionSummary } from "../model/generated/SessionSummary";
import { parseRoute, routeHash } from "./shell/route";
import { errorText } from "./ui/errorText";
import { showToast } from "./ui/Toast";

const route = () => parseRoute(window.location.hash);

async function findSample(): Promise<SessionSummary | undefined> {
  return (await listSessions()).find((s) => s.is_sample);
}

/**
 * The sample with a finished cache: ingests it when needed and waits for the end (the session list
 * shows the progress meanwhile). Undefined when `signal` aborted the wait;
 * throws when the ingest fails.
 */
async function ingestedSample(
  sample: SessionSummary,
  signal: AbortSignal,
): Promise<SessionSummary | undefined> {
  if (sample.status.type === "ingested") return sample;
  let finished = () => {};
  const done = new Promise<void>((resolve) => (finished = resolve));
  signal.addEventListener("abort", finished);
  const ingesting = async () => (await findSample())?.status.type === "ingesting";
  // subscribed before the request, so the end of the job is not missed
  const stop = [
    subscribeIngest(sample.key, (e) => {
      if (e.type === "finished") finished();
    }),
    // the end may have come while the socket was down; on an error the next one asks again
    subscribeReconnect(() => {
      ingesting().then(
        (still) => still || finished(),
        () => {},
      );
    }),
  ];
  try {
    if (sample.status.type !== "ingesting") {
      await startIngest(sample.key);
      await done;
    } else if (await ingesting()) {
      // a job that ran already had not ended before the subscription
      await done;
    }
  } finally {
    for (const f of stop) f();
  }
  if (signal.aborted) return undefined;
  const now = await findSample();
  if (now && now.status.type !== "ingested") {
    throw now.status.type === "failed" ? now.status : new Error(now.status.type);
  }
  return now;
}

/** The start that waits for the sample, null when none does. */
const useStart = create<{ waiting: AbortController | null }>()(() => ({ waiting: null }));

/** True while the sample session is being prepared for the tour. */
export const useSampleStarting = (): boolean => useStart((s) => s.waiting !== null);

/** Stops a waiting openSampleAndTour(); the ingest itself goes on. */
export function cancelSampleAndTour(): void {
  useStart.getState().waiting?.abort();
  useStart.setState({ waiting: null });
}

/**
 * Opens the sample session from the session picker, ingesting it first when needed, and starts the
 * tour there. Without a sample the tour starts in the picker. A second call while the first still
 * waits does nothing. Leaving the picker for anything but the sample stops it.
 */
export async function openSampleAndTour(): Promise<void> {
  if (useStart.getState().waiting) return;
  const start = new AbortController();
  const { signal } = start;
  useStart.setState({ waiting: start });
  let sample: SessionSummary | undefined;
  const onHash = () => {
    const r = route();
    if (r.screen !== "workspace" || r.key !== sample?.key) cancelSampleAndTour();
  };
  window.addEventListener("hashchange", onHash, { signal });
  try {
    sample = await findSample();
    const ready = sample && !signal.aborted ? await ingestedSample(sample, signal) : undefined;
    if (signal.aborted) return;
    window.removeEventListener("hashchange", onHash);
    if (ready) window.location.hash = routeHash({ screen: "workspace", key: ready.key });
    useHelpStore.getState().startTour();
  } catch (e) {
    if (!signal.aborted) {
      showToast(i18n.t("start.sampleFailed", { reason: errorText(e) }), "error");
    }
  } finally {
    window.removeEventListener("hashchange", onHash);
    if (useStart.getState().waiting === start) useStart.setState({ waiting: null });
  }
}

/** Starts the tour in the open session, or in the sample when the picker is shown. */
export async function startTourWithSession(): Promise<void> {
  if (route().screen === "workspace") useHelpStore.getState().startTour();
  else await openSampleAndTour();
}
