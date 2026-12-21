// Autosave of the workspace (session effect "persistence", see register.ts): on session open the
// saved workspace "default" is loaded, or the workspace starts empty; every later change of the
// views, layout, conditions, window or playhead is saved one second after the last change. Every
// PUT carries the revision of the saved workspace it is based on; when another tab or window saved
// meanwhile the server answers 409 workspace_conflict, saving stops and ConflictDialog asks.
import { useLayoutEffect } from "react";
import { ApiError, getWorkspace, putWorkspace } from "../../data/api";
import i18n from "../../i18n";
import type { Workspace } from "../../model/generated/Workspace";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { DEFAULT_WORKSPACE, useWorkspaceStore } from "../stores/workspaceStore";
import { sameJson } from "../../model/sameJson";
import { errorText } from "../ui/errorText";
import { showToast, type Toast } from "../ui/Toast";
import { openConflictDialog } from "./ConflictDialog";
import { useLoadState, workspaceLoaded } from "./loadState";

export { DEFAULT_WORKSPACE };

/** Time from the last change to the save, in ms. */
export const SAVE_DELAY_MS = 1000;
/**
 * Longest time from an edit (of the views, layout or conditions) to its save, in ms: playback moves
 * the playhead at every frame, and each move restarts the wait of SAVE_DELAY_MS.
 */
export const MAX_EDIT_WAIT_MS = 5000;
/**
 * Time between two save attempts while the session is being ingested (409 ingesting), in ms; also
 * the first wait before a pending save (below) is tried again.
 */
export const INGEST_RETRY_MS = 5000;
/** Longest wait between two tries of a pending save, in ms (the wait doubles up to this). */
export const PENDING_RETRY_MAX_MS = 60_000;

/**
 * The revision of the saved workspace "default" per session key, as the server answered it last
 * (GET or PUT); 0 when none is saved. Every PUT of that key sends it (useWorkspacePersistence).
 */
const revisions = new Map<string, number>();

/**
 * Per session key the workspaces sent since the last answered PUT whose answer never came: the
 * server may have saved one of them and moved its revision on (adoptOwnSave).
 */
const unanswered = new Map<string, Workspace[]>();

/**
 * PUTs `ws` as the workspace "default" of `key`, based on the revision known for `key`. A conflict
 * with a save of this page whose answer was lost is none: the PUT is sent again on top of it.
 */
async function putDefault(key: string, ws: Workspace): Promise<void> {
  try {
    await putOnce(key, ws);
  } catch (e) {
    if (!isConflict(e) || !(await adoptOwnSave(key))) throw e;
    await putOnce(key, ws);
  }
}

async function putOnce(key: string, ws: Workspace): Promise<void> {
  try {
    const answer = await putWorkspace(key, DEFAULT_WORKSPACE, { ...ws, revision: revisionOf(key) });
    revisions.set(key, answer.revision);
    unanswered.delete(key);
  } catch (e) {
    // below 500 the server answered that it did not save
    const answered = e instanceof ApiError && e.status > 0 && e.status < 500;
    if (!answered) unanswered.set(key, [...(unanswered.get(key) ?? []), ws]);
    throw e;
  }
}

/** Share by which a number read back may differ: the server rounds the last bit of some decimals. */
const READ_BACK_TOLERANCE = 1e-15;

/** Takes over the saved revision of `key` when it is a save of this page; false when it is not. */
async function adoptOwnSave(key: string): Promise<boolean> {
  const sent = unanswered.get(key);
  if (!sent) return false;
  let saved: Workspace | null;
  try {
    saved = await getWorkspace(key, DEFAULT_WORKSPACE);
  } catch {
    return false;
  }
  if (saved === null) return false;
  const { revision } = saved;
  const own = sent.some((ws) => sameJson({ ...ws, revision }, saved, READ_BACK_TOLERANCE));
  if (!own) return false;
  revisions.set(key, revision);
  unanswered.delete(key);
  return true;
}

function revisionOf(key: string): number {
  return revisions.get(key) ?? 0;
}

/** 409 workspace_conflict: the saved workspace moved on since this page saw it. */
function isConflict(e: unknown): e is ApiError {
  return e instanceof ApiError && e.code === "workspace_conflict";
}

/** The saved revision a workspace_conflict answer names, else null. */
function conflictRevision(e: ApiError): number | null {
  const r = e.details?.revision;
  return typeof r === "number" && Number.isSafeInteger(r) && r >= 0 ? r : null;
}

/** The load of `key` answered; `savingOff`: the saved workspace could not be loaded. */
const settle = (key: string | null, savingOff = false) =>
  useLoadState.setState({ settledKey: key, savingOffKey: savingOff ? key : null });

/** A workspace that left its session unsaved (the save on close failed), kept until it is saved. */
interface PendingSave {
  ws: Workspace;
  /**
   * The PUT in flight, never rejects: the last save of the visit at close, then each PUT of `ws`. A
   * reopen of the key waits for it.
   */
  after: Promise<void> | null;
  /** A PUT of `ws` was answered with success. */
  saved: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** Wait before the next try, in ms. */
  delay: number;
  /** The failure toast was shown, so success says so too. */
  told: boolean;
  /**
   * The server refused it with workspace_conflict: kept without retries until a reopen of the
   * key asks the user (ConflictDialog) or the cache is removed (forgetWorkspace).
   */
  conflict: boolean;
}

/** Pending saves by session key; lost on a page reload (beforeunload asks first). */
const pending = new Map<string, PendingSave>();

/** Makes the browser ask before the page goes; some browsers read only returnValue. */
function askBeforeUnload(e: BeforeUnloadEvent): void {
  e.preventDefault();
  e.returnValue = "";
}

function onUnloadWithPending(e: BeforeUnloadEvent): void {
  if (pending.size > 0) askBeforeUnload(e);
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
    saved: false,
    timer: null,
    delay: INGEST_RETRY_MS,
    told: older?.told ?? false,
    conflict: false,
  };
  pending.set(key, entry);
  if (!unloadGuard) {
    unloadGuard = true;
    window.addEventListener("beforeunload", onUnloadWithPending);
  }
  const attempt = () => {
    entry.timer = null;
    if (pending.get(key) !== entry) return;
    entry.after = putDefault(key, ws).then(
      () => {
        entry.saved = true;
        if (pending.get(key) !== entry) return;
        pending.delete(key);
        if (entry.told) showToast(i18n.t("persistence.pendingSaved"));
      },
      (e: unknown) => {
        if (pending.get(key) !== entry) return;
        if (isConflict(e)) {
          // another tab or window saved meanwhile: no retry, the reopen of the key asks
          entry.conflict = true;
          showToast(i18n.t("persistence.closeSaveConflict"), "warn");
          return;
        }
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

/**
 * A 4xx answer other than 409 (ingesting, not_ingested, stale: an ingest or a commit of the
 * cache may still end it): trying the same request again cannot help. 409 workspace_conflict is
 * handled before (isConflict) and never retried.
 */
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

/**
 * The visit of the open session, for the import (turnSavingOn) and the cache removal
 * (forgetWorkspace: discard).
 */
let active: { key: string; turnOn(): void; discard(): void } | null = null;

/**
 * True when the open session `key` has answered its load but saving is off (the saved workspace
 * could not be loaded or read), so an import would not be saved.
 */
export function workspaceSavingOff(key: string): boolean {
  return useLoadState.getState().savingOffKey === key;
}

/**
 * Turns saving on for the open session `key` after the user chose to replace a saved workspace
 * that could not be read (import): the workspace in the store is saved from now on, also a
 * pending save of `key` is dropped, since the import replaces it.
 */
export function turnSavingOn(key: string): void {
  if (active !== null && active.key === key) active.turnOn();
}

/**
 * Forgets what this page keeps for session `key`: its pending save (retries stop) and the revision
 * of its saved workspace. Called after "Remove from cache" removed the cache and with it the saved
 * workspaces, so an unsaved close-save does not come back after the next ingest.
 */
export function forgetWorkspace(key: string): void {
  // the open visit of `key` saves nothing more, also not when it closes right after
  if (active !== null && active.key === key) active.discard();
  takePending(key);
  revisions.delete(key);
  unanswered.delete(key);
}

/** Drops every pending save and its retries, and every known revision (tests). */
export function forgetPendingSaves(): void {
  for (const entry of pending.values()) if (entry.timer) clearTimeout(entry.timer);
  pending.clear();
  revisions.clear();
  unanswered.clear();
  settle(null);
}

/** Empties the workspace store at once: no views, layout, selection or conditions. */
function resetWorkspace(): void {
  useWorkspaceStore.setState({
    name: DEFAULT_WORKSPACE,
    views: {},
    viewOrder: [],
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
 * read turns saving off, so the saved workspace is not overwritten by one that never saw it; the
 * toast of a failed one offers Retry, the header says that saving is off (SavingOff), and leaving
 * the session says that the changes are lost. Changes not saved when the session closes are kept
 * per session key and retried (keepPending); a reopen of that key PUTs them before it loads, so
 * they win over the server copy.
 * A 409 workspace_conflict (another tab or window saved since) is not retried: saving stops and
 * ConflictDialog asks "Load theirs" (GET and load, unsaved changes here are dropped) or "Keep
 * mine" (PUT based on the revision the server named, overwriting theirs on purpose).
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
  /** When the oldest edit that no save has taken yet was made (Date.now()), null: none waits. */
  let editAt: number | null = null;
  /** Error code of the last failed save, null after a success. */
  let failing: string | null = null;
  /** The toast of the failure shown last and its error code. */
  let failToast: Toast | null = null;
  let shownCode: string | null = null;
  /** The toast of a failed load with its Retry. */
  let loadToast: Toast | null = null;
  /** A save was refused with workspace_conflict: nothing is saved until the user chooses. */
  let conflict = false;
  /** The saved revision the conflict named (Keep mine saves based on it), null: unknown. */
  let conflictAt: number | null = null;
  /** Closes the open ConflictDialog, null while none is open. */
  let closeDialog: (() => void) | null = null;
  /** The cache of the session was removed: nothing of this visit is saved any more. */
  let discarded = false;

  const schedule = (ms: number) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void save();
    }, ms);
  };

  /**
   * A change to save. `edit`: a change of the workspace store (views, layout, conditions), not of
   * the window or playhead, which playback moves all the time; an edit waits MAX_EDIT_WAIT_MS at
   * most.
   */
  const noteChange = (edit: boolean) => {
    if (!loaded || stopped || discarded) return;
    changes += 1;
    // an edit while the question is unanswered (it was closed) asks again
    if (conflict) {
      if (edit) askConflict();
      return;
    }
    const now = Date.now();
    if (edit) editAt ??= now;
    const longest = editAt === null ? SAVE_DELAY_MS : editAt + MAX_EDIT_WAIT_MS - now;
    schedule(Math.max(0, Math.min(SAVE_DELAY_MS, longest)));
  };

  const snapshot = (): Workspace => ({
    ...store.getState().toWorkspace(key),
    name: DEFAULT_WORKSPACE,
  });

  const report = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : "unknown";
    // the same failure adds no toast while its toast is up; the wait for an ingest repeats by
    // itself and says so once per wait
    if (failToast?.open && shownCode === code) return;
    if (code === "ingesting" && failing === "ingesting") return;
    failing = code;
    shownCode = code;
    failToast =
      code === "ingesting"
        ? showToast(i18n.t("persistence.saveWaitsIngest"), "warn")
        : showToast(i18n.t("persistence.saveFailed", { reason: errorText(e) }), "error");
  };

  const save = async (): Promise<void> => {
    if (discarded) return;
    if (running) {
      again = true;
      return;
    }
    const startedAt = changes;
    const ws = snapshot();
    const edited = editAt !== null;
    editAt = null;
    const attempt = (async () => {
      try {
        await putDefault(key, ws);
        failing = null;
        if (!stopped && changes === startedAt) store.getState().markSaved();
      } catch (e) {
        if (stopped) return; // the stop function already sent the newest state
        if (isConflict(e)) {
          enterConflict(e);
          return;
        }
        // the edits of this save wait again; from now, so a frame of playback does not retry at once
        if (edited) editAt ??= Date.now();
        report(e);
        if (e instanceof ApiError && e.code === "ingesting") schedule(INGEST_RETRY_MS);
      }
    })();
    running = attempt;
    await attempt;
    running = null;
    if (again && !stopped && !conflict) {
      again = false;
      schedule(SAVE_DELAY_MS);
    }
  };

  /** Saving stops (no retry, a scheduled save is dropped) and the user is asked. */
  const enterConflict = (e: ApiError) => {
    conflict = true;
    conflictAt = conflictRevision(e);
    again = false;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    askConflict();
  };

  const askConflict = () => {
    if (closeDialog !== null || stopped) return;
    closeDialog = openConflictDialog({
      onLoadTheirs: () => {
        closeDialog = null;
        void loadTheirs();
      },
      onKeepMine: () => {
        closeDialog = null;
        void keepMine();
      },
      onClose: () => {
        closeDialog = null;
      },
    });
  };

  /** Load theirs: the saved workspace replaces the one here (its unsaved changes are dropped). */
  const loadTheirs = async () => {
    let ws: Workspace | null;
    try {
      ws = await getWorkspace(key, DEFAULT_WORKSPACE);
    } catch (e) {
      if (stopped) return;
      showToast(i18n.t("persistence.loadFailed", { reason: errorText(e) }), "error");
      askConflict();
      return;
    }
    if (stopped) return;
    // the load sets window and playhead: not a change of this page
    loaded = false;
    if (ws === null) {
      resetWorkspace();
    } else {
      // theirs is read before anything here is replaced: when this build cannot read it, mine
      // stays on screen (unsaved) and the question is asked again
      try {
        store.getState().load(ws);
      } catch (e) {
        loaded = true;
        showToast(i18n.t("persistence.loadFailed", { reason: errorText(e) }), "error");
        askConflict();
        return;
      }
    }
    revisions.set(key, ws?.revision ?? 0);
    conflict = false;
    loaded = true;
    store.getState().markSaved();
  };

  /** Keep mine: saved over theirs, based on the revision the conflict named (else a GET). */
  const keepMine = async () => {
    let revision = conflictAt;
    if (revision === null) {
      try {
        revision = (await getWorkspace(key, DEFAULT_WORKSPACE))?.revision ?? 0;
      } catch (e) {
        if (stopped) return;
        showToast(i18n.t("persistence.saveFailed", { reason: errorText(e) }), "error");
        askConflict();
        return;
      }
    }
    if (stopped) return;
    revisions.set(key, revision);
    conflict = false;
    failing = null;
    editAt ??= Date.now();
    await save();
  };

  /** An import or a template was loaded and is not marked changed yet: that mark is an edit. */
  let replaced = false;
  const unsubscribeWorkspace = store.subscribe((s, prev) => {
    const edited =
      s.views !== prev.views ||
      s.layout !== prev.layout ||
      s.conditions !== prev.conditions ||
      s.name !== prev.name;
    if (edited && !s.dirty && loaded) replaced = true;
    if (s.dirty && (edited || !prev.dirty)) {
      noteChange(edited || replaced);
      replaced = false;
    }
  });
  // Window and playhead are part of the workspace but live in the time store (M2.16).
  const unsubscribeTime = useTimeStore.subscribe((s, prev) => {
    if (!loaded || stopped) return;
    if (s.window === prev.window && s.playheadNs === prev.playheadNs) return;
    if (!store.getState().dirty) store.setState({ dirty: true });
    else noteChange(false);
  });

  // A reload or a closed tab with unsaved changes asks first, also while saving is off.
  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (!discarded && (store.getState().dirty || running)) askBeforeUnload(e);
  };
  window.addEventListener("beforeunload", onBeforeUnload);

  /** Takes `ws` into the store; false (store unchanged, toast) when it cannot be loaded. */
  const loadInto = (ws: Workspace): boolean => {
    try {
      store.getState().load(ws);
      return true;
    } catch (e) {
      showToast(i18n.t("persistence.loadFailed", { reason: errorText(e) }), "error");
      return false;
    }
  };

  /** The load answered: saving on, and edits made while it ran (none saved) are saved. */
  const startSaving = () => {
    loaded = true;
    useLoadState.setState({ savingOffKey: null });
    loadToast?.close();
    if (store.getState().dirty) noteChange(true);
  };

  /** Loads the saved workspace; a failed GET leaves saving off and offers Retry. */
  const load = async () => {
    let ws: Workspace | null;
    try {
      ws = await getWorkspace(key, DEFAULT_WORKSPACE);
    } catch (e) {
      if (stopped) return;
      settle(key, true);
      const text = i18n.t("persistence.load.failed", { reason: errorText(e) });
      loadToast = showToast(text, "warn", {
        label: i18n.t("persistence.load.retry"),
        run: () => {
          if (stopped || loaded || discarded) return;
          settle(null); // no edits while it loads, as the first time
          void load();
        },
      });
      return;
    }
    if (stopped) return;
    revisions.set(key, ws?.revision ?? 0);
    const readable = ws === null || loadInto(ws);
    settle(key, !readable);
    // a saved workspace that cannot be read keeps saving off, like a failed GET
    if (readable) startSaving();
  };

  const begin = async () => {
    // Changes this key could not save when it closed win over the server copy: PUT them first.
    const taken = takePending(key);
    if (taken) {
      const carried = taken.ws;
      try {
        // after the PUT in flight, so the server gets them in order and none twice
        await taken.after;
        if (!taken.saved) await putDefault(key, carried);
      } catch (e) {
        if (stopped) {
          keepPending(key, carried, null);
          return;
        }
        if (isConflict(e)) {
          // saved elsewhere since they were left: show them and ask which to keep
          const shown = loadInto(carried);
          settle(key, !shown);
          if (!shown) {
            keepPending(key, carried, null);
            return;
          }
          loaded = true;
          store.setState({ dirty: true });
          enterConflict(e);
          return;
        }
        // not saved yet: work on them here, the autosave keeps trying
        const shown = loadInto(carried);
        settle(key, !shown);
        if (!shown) {
          keepPending(key, carried, null); // not loadable here: keep trying to save it as it is
          return;
        }
        store.setState({ dirty: true });
        startSaving();
        return;
      }
    }
    await load();
  };
  void begin();

  const control = {
    key,
    turnOn: () => {
      if (stopped || loaded) return;
      takePending(key);
      startSaving();
    },
    discard: () => {
      discarded = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      closeDialog?.();
      closeDialog = null;
    },
  };
  active = control;

  return () => {
    stopped = true;
    if (active === control) active = null;
    if (workspaceLoaded(key)) settle(null);
    loadToast?.close();
    unsubscribeWorkspace();
    unsubscribeTime();
    window.removeEventListener("beforeunload", onBeforeUnload);
    if (timer !== null) clearTimeout(timer);
    closeDialog?.();
    closeDialog = null;
    // Leaving the session with changes not saved yet: keep them and send them, after a save in
    // flight, until the server takes them.
    if (!discarded && store.getState().dirty) {
      if (loaded) keepPending(key, snapshot(), running);
      else showToast(i18n.t("persistence.leftUnsaved"), "warn");
    }
    // the next session starts from an empty store, so nothing of this one queries its key
    resetWorkspace();
  };
}
