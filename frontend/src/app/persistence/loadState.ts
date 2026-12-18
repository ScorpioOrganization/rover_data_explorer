// Whether the saved workspace of the open session has answered its load. Until then nothing may be
// edited: the answer would replace it.
import { create } from "zustand";

/** `settledKey`: the session whose load has answered (loaded, none saved, or failed), else null. */
export const useLoadState = create<{ settledKey: string | null }>()(() => ({ settledKey: null }));

/** True once the load of `key`'s saved workspace has answered. */
export function workspaceLoaded(key: string): boolean {
  return useLoadState.getState().settledKey === key;
}

/** workspaceLoaded as a hook. */
export function useWorkspaceLoaded(key: string | null): boolean {
  return useLoadState((s) => key !== null && s.settledKey === key);
}

/**
 * Calls `close` (a question about the workspace of `key`) when that session is left or its
 * workspace loads again: an answer would then mean another workspace.
 */
export function closeWhenLeft(key: string, close: () => void): void {
  const stop = useLoadState.subscribe((s) => {
    if (s.settledKey === key) return;
    stop();
    close();
  });
}
