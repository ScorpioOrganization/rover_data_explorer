// Autosave of the workspace (session effect "persistence", see register.ts): on session open the
// saved workspace "default" is loaded, or the workspace starts empty; every later change of the
// views, layout, conditions, window or playhead is saved one second after the last change.
import { useLayoutEffect } from "react";
import { ApiError, getWorkspace, putWorkspace } from "../../data/api";
import i18n from "../../i18n";
import type { Workspace } from "../../model/generated/Workspace";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { DEFAULT_WORKSPACE, useWorkspaceStore } from "../stores/workspaceStore";
import { errorText } from "../ui/errorText";
import { showToast } from "../ui/Toast";
import { keepWorkspaceValid } from "./importWorkspace";

export { DEFAULT_WORKSPACE };

/** Time from the last change to the save, in ms. */
export const SAVE_DELAY_MS = 1000;
/** Time between two save attempts while the session is being ingested (409 ingesting), in ms. */
export const INGEST_RETRY_MS = 5000;

/** Empties the workspace store at once: no views, layout, selection or conditions. */
function resetWorkspace(): void {
  useWorkspaceStore.setState({
    name: DEFAULT_WORKSPACE,
    views: {},
    layout: null,
    selectedViewId: null,
    conditions: [],
    dirty: false,
  });
}

/**
 * Loads and autosaves the workspace "default" of the open session; runs as a session effect once
 * the session's schema is loaded (the load normalizes views with the schema). The workspace store
 * is emptied before the first paint, so views of the previous session never query this one, and
 * nothing is saved before the load answered. A failed save shows a toast once and is tried again
 * with the next change (409 ingesting: every INGEST_RETRY_MS by itself); edits stay in the store
 * meanwhile. A load that fails turns saving off for this session, so the saved workspace is not
 * overwritten by one that never saw it.
 */
export function useWorkspacePersistence(): void {
  const key = useSessionStore((s) => s.key);
  const ready = useSessionStore((s) => s.schema !== null);
  useLayoutEffect(() => {
    if (key === null || !ready) return;
    return startPersistence(key);
  }, [key, ready]);
}

/** Starts load and autosave for `key`; returns the stop function (saves pending changes). */
function startPersistence(key: string): () => void {
  resetWorkspace();
  const store = useWorkspaceStore;
  let loaded = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The save running now, if any; a new save waits for it so PUTs reach the server in order. */
  let running: Promise<void> | null = null;
  /** A change happened while a save ran: save again after it. */
  let again = false;
  /** Counts changes; a save clears `dirty` only when no change came after it started. */
  let changes = 0;
  /** Error code of the failure shown last; the same failure again shows no new toast. */
  let failing: string | null = null;

  const schedule = (ms: number) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void save();
    }, ms);
  };

  const noteChange = () => {
    if (!loaded || stopped) return;
    changes += 1;
    schedule(SAVE_DELAY_MS);
  };

  const snapshot = (): Workspace => ({
    ...store.getState().toWorkspace(key),
    name: DEFAULT_WORKSPACE,
  });

  const report = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : "unknown";
    if (code === failing) return;
    failing = code;
    if (code === "ingesting") showToast(i18n.t("persistence.saveWaitsIngest"), "warn");
    else showToast(i18n.t("persistence.saveFailed", { reason: errorText(e) }), "error");
  };

  const save = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    const startedAt = changes;
    const ws = snapshot();
    const attempt = (async () => {
      try {
        await putWorkspace(key, DEFAULT_WORKSPACE, ws);
        failing = null;
        if (!stopped && changes === startedAt) store.getState().markSaved();
      } catch (e) {
        if (stopped) return; // the stop function already sent the newest state
        report(e);
        if (e instanceof ApiError && e.code === "ingesting") schedule(INGEST_RETRY_MS);
      }
    })();
    running = attempt;
    await attempt;
    running = null;
    if (again && !stopped) {
      again = false;
      schedule(SAVE_DELAY_MS);
    }
  };

  const unsubscribeWorkspace = store.subscribe((s, prev) => {
    const edited =
      s.views !== prev.views ||
      s.layout !== prev.layout ||
      s.conditions !== prev.conditions ||
      s.name !== prev.name;
    if (s.dirty && (edited || !prev.dirty)) noteChange();
  });
  // Window and playhead are part of the workspace but live in the time store (M2.16).
  const unsubscribeTime = useTimeStore.subscribe((s, prev) => {
    if (!loaded || stopped) return;
    if (s.window === prev.window && s.playheadNs === prev.playheadNs) return;
    if (!store.getState().dirty) store.setState({ dirty: true });
    else noteChange();
  });

  // A reload or a closed tab with unsaved changes asks first.
  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (loaded && (store.getState().dirty || running)) e.preventDefault();
  };
  window.addEventListener("beforeunload", onBeforeUnload);

  getWorkspace(key, DEFAULT_WORKSPACE).then(
    (ws) => {
      if (stopped) return;
      const ctx = useSessionStore.getState().ctx;
      if (ws && ctx) {
        try {
          store.getState().load(keepWorkspaceValid(ws, ctx));
        } catch (e) {
          resetWorkspace();
          showToast(i18n.t("persistence.loadUnreadable", { reason: errorText(e) }), "error");
        }
      }
      loaded = true;
    },
    (e: unknown) => {
      if (stopped) return;
      showToast(i18n.t("persistence.loadFailed", { reason: errorText(e) }), "error");
    },
  );

  return () => {
    stopped = true;
    unsubscribeWorkspace();
    unsubscribeTime();
    window.removeEventListener("beforeunload", onBeforeUnload);
    if (timer !== null) clearTimeout(timer);
    if (!loaded || !store.getState().dirty) return;
    // Leaving the session with changes not saved yet: send them now, after a save in flight.
    const ws = snapshot();
    const send = () =>
      putWorkspace(key, DEFAULT_WORKSPACE, ws).then(
        () => {},
        (e: unknown) =>
          showToast(i18n.t("persistence.saveFailed", { reason: errorText(e) }), "error"),
      );
    void (running ? running.then(send) : send());
  };
}
