// The synthetic sample session (SessionSummary.is_sample) and the tour that runs in it.
import { listSessions, startIngest } from "../data/api";
import { subscribeIngest } from "../data/events";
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
 * shows the progress meanwhile). Undefined when there is no sample; throws when the ingest fails.
 */
async function ingestedSample(): Promise<SessionSummary | undefined> {
  const sample = await findSample();
  if (!sample || sample.status.type === "ingested") return sample;
  let finished = () => {};
  const done = new Promise<void>((resolve) => (finished = resolve));
  // subscribed before the request, so the end of the job is not missed
  const stop = subscribeIngest(sample.key, (e) => {
    if (e.type === "finished") finished();
  });
  try {
    // a job that runs already may have ended before the subscription: look again
    const running =
      sample.status.type === "ingesting" && (await findSample())?.status.type === "ingesting";
    if (sample.status.type !== "ingesting") await startIngest(sample.key);
    if (running || sample.status.type !== "ingesting") await done;
  } finally {
    stop();
  }
  const now = await findSample();
  if (now && now.status.type !== "ingested") {
    throw now.status.type === "failed" ? now.status : new Error(now.status.type);
  }
  return now;
}

let running: Promise<void> | null = null;

async function run(): Promise<void> {
  try {
    const sample = await ingestedSample();
    // the user opened a session meanwhile: leave them there
    if (route().screen !== "sessions") return;
    if (sample) window.location.hash = routeHash({ screen: "workspace", key: sample.key });
    useHelpStore.getState().startTour();
  } catch (e) {
    showToast(i18n.t("start.sampleFailed", { reason: errorText(e) }), "error");
  }
}

/**
 * Opens the sample session from the session picker, ingesting it first when needed, and starts the
 * tour there. Without a sample the tour starts in the picker. A second call while the first still
 * waits does nothing new.
 */
export function openSampleAndTour(): Promise<void> {
  running ??= run().finally(() => {
    running = null;
  });
  return running;
}

/** Starts the tour in the open session, or in the sample when the picker is shown. */
export async function startTourWithSession(): Promise<void> {
  if (route().screen === "workspace") useHelpStore.getState().startTour();
  else await openSampleAndTour();
}
