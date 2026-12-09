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
/**
 * Time between two save attempts while the session is being ingested (409 ingesting), in ms; also
 * the first wait before a pending save (below) is tried again.
 */
export const INGEST_RETRY_MS = 5000;
/** Longest wait between two tries of a pending save, in ms (the wait doubles up to this). */
export const PENDING_RETRY_MAX_MS = 60_000;

/** The session key whose first load has answered (loaded, none saved, or failed), else null. */
let settledKey: string | null = null;

/**
 * True once the first load of `key`'s saved workspace has answered, so an import into it is not
 * replaced by that load.
 */
export function workspaceLoaded(key: string): boolean {
  return settledKey === key;
}

/** A workspace that left its session unsaved (the save on close failed), kept until it is saved. */
interface PendingSave {
  ws: Workspace;
  /** The save of the visit that was in flight at close; every PUT of `ws` waits for it. */
  after: Promise<void> | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** Wait before the next try, in ms. */
  delay: number;
  /** The failure toast was shown, so success says so too. */
  told: boolean;
}

/** Pending saves by session key; lost on a page reload (beforeunload asks first). */
const pending = new Map<string, PendingSave>();

function onUnloadWithPending(e: BeforeUnloadEvent): void {
  if (pending.size === 0) return;
  e.preventDefault();
}
let unloadGuard = false;

/**
 * Keeps `ws` as the unsaved workspace of `key` and PUTs it, after `after` when given, until the
 * server takes it: the wait starts at INGEST_RETRY_MS and doubles up to PENDING_RETRY_MAX_MS. A
 * reopen of `key` takes it over (takePending).
 */
function keepPending(key: string, ws: Workspace, after: Promise<void> | null): void {
  const older = pending.get(key);
  if (older?.timer) clearTimeout(older.timer);
  const entry: PendingSave = {
    ws,
    after,
    timer: null,
    delay: INGEST_RETRY_MS,
    told: older?.told ?? false,
  };
  pending.set(key, entry);
  if (!unloadGuard) {
    unloadGuard = true;
    window.addEventListener("beforeunload", onUnloadWithPending);
  }
  const attempt = () => {
    entry.timer = null;
    if (pending.get(key) !== entry) return;
    putWorkspace(key, DEFAULT_WORKSPACE, ws).then(
      () => {
        if (pending.get(key) !== entry) return;
        pending.delete(key);
        if (entry.told) showToast(i18n.t("persistence.pendingSaved"));
      },
      (e: unknown) => {
        if (pending.get(key) !== entry) return;
        if (isPermanent(e)) {
          // the server will never take it (session gone, request refused): stop and say so
          pending.delete(key);
          showToast(i18n.t("persistence.closeSaveRefused", { reason: errorText(e) }), "error");
          return;
        }
        if (!entry.told) {
          entry.told = true;
          showToast(i18n.t("persistence.closeSaveFailed", { reason: errorText(e) }), "warn");
        }
        entry.timer = setTimeout(attempt, entry.delay);
        entry.delay = Math.min(entry.delay * 2, PENDING_RETRY_MAX_MS);
      },
    );
  };
  if (after) void after.then(attempt);
  else attempt();
}

/** A 4xx answer other than 409 (ingesting): trying the same request again cannot help. */
function isPermanent(e: unknown): boolean {
  return e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 409;
}

/** Removes and returns the pending save of `key` (its retries stop), or null. */
function takePending(key: string): PendingSave | null {
  const entry = pending.get(key);
  if (!entry) return null;
  if (entry.timer) clearTimeout(entry.timer);
  pending.delete(key);
  return entry;
}

/** The visit of the open session, for the import (workspaceSavingOff, turnSavingOn). */
let active: { key: string; savingOff(): boolean; turnOn(): void } | null = null;

/**
 * True when the open session `key` has answered its load but saving is off (the saved workspace
 * could not be loaded or read), so an import would not be saved.
 */
export function workspaceSavingOff(key: string): boolean {
  return active !== null && active.key === key && active.savingOff();
}

/**
 * Turns saving on for the open session `key` after the user chose to replace a saved workspace
 * that could not be read (import): the workspace in the store is saved from now on, also a
 * pending save of `key` is dropped, since the import replaces it.
 */
export function turnSavingOn(key: string): void {
  if (active !== null && active.key === key) active.turnOn();
}

/** Drops every pending save and its retries (tests). */
export function forgetPendingSaves(): void {
  for (const entry of pending.values()) if (entry.timer) clearTimeout(entry.timer);
  pending.clear();
  settledKey = null;
}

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
 * is emptied when a session closes (and again on open), so views and conditions of the previous
 * session never query this one, and nothing is saved before the load answered. A failed save
 * shows a toast once and is tried again with the next change (409 ingesting: every
 * INGEST_RETRY_MS by itself); edits stay in the store meanwhile. A load that fails or cannot be
 * read turns saving off for this visit, so the saved workspace is not overwritten by one that
 * never saw it. Changes not saved when the session closes are kept per session key and retried
 * (keepPending); a reopen of that key PUTs them before it loads, so they win over the server copy.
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

  /** Takes `ws` into the store; false (store emptied, toast) when it cannot be loaded. */
  const loadInto = (ws: Workspace): boolean => {
    const ctx = useSessionStore.getState().ctx;
    try {
      if (!ctx) throw new Error("no schema context");
      store.getState().load(keepWorkspaceValid(ws, ctx));
      return true;
    } catch (e) {
      resetWorkspace();
      showToast(i18n.t("persistence.loadFailed", { reason: errorText(e) }), "error");
      return false;
    }
  };

  /** The load answered: saving on, and edits made while it ran (none saved) are saved. */
  const startSaving = () => {
    loaded = true;
    if (store.getState().dirty) noteChange();
  };

  const begin = async () => {
    // Changes this key could not save when it closed win over the server copy: PUT them first.
    const taken = takePending(key);
    if (taken) {
      const carried = taken.ws;
      try {
        // after the previous visit's save in flight, so the server gets them in order
        if (taken.after) await taken.after.catch(() => {});
        await putWorkspace(key, DEFAULT_WORKSPACE, carried);
      } catch {
        if (stopped) {
          keepPending(key, carried, null);
          return;
        }
        // not saved yet: work on them here, the autosave keeps trying
        settledKey = key;
        if (!loadInto(carried)) {
          keepPending(key, carried, null); // not loadable here: keep trying to save it as it is
          return;
        }
        startSaving();
        store.setState({ dirty: true });
        return;
      }
    }
    let ws: Workspace | null;
    try {
      ws = await getWorkspace(key, DEFAULT_WORKSPACE);
    } catch (e) {
      if (stopped) return;
      settledKey = key;
      showToast(i18n.t("persistence.loadFailed", { reason: errorText(e) }), "error");
      return;
    }
    if (stopped) return;
    settledKey = key;
    // a saved workspace that cannot be loaded keeps saving off, like a failed GET
    if (ws && !loadInto(ws)) return;
    startSaving();
  };
  void begin();

  const control = {
    key,
    savingOff: () => settledKey === key && !loaded && !stopped,
    turnOn: () => {
      if (stopped || loaded) return;
      takePending(key);
      startSaving();
    },
  };
  active = control;

  return () => {
    stopped = true;
    if (active === control) active = null;
    if (settledKey === key) settledKey = null;
    unsubscribeWorkspace();
    unsubscribeTime();
    window.removeEventListener("beforeunload", onBeforeUnload);
    if (timer !== null) clearTimeout(timer);
    // Leaving the session with changes not saved yet: keep them and send them, after a save in
    // flight, until the server takes them.
    if (loaded && store.getState().dirty) keepPending(key, snapshot(), running);
    // the next session starts from an empty store, so nothing of this one queries its key
    resetWorkspace();
  };
}
