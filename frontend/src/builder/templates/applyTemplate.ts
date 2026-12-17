import { keepWorkspaceValid } from "../../app/persistence/importWorkspace";
import { turnSavingOn, workspaceLoaded } from "../../app/persistence/useWorkspacePersistence";
import { useSessionStore } from "../../app/stores/sessionStore";
import { DEFAULT_WORKSPACE, useWorkspaceStore } from "../../app/stores/workspaceStore";
import type { BindResult } from "../../model/generated/BindResult";
import { applyRows } from "./applyRows";

/**
 * Replaces the workspace of the open session by a bound template, laid out in its rows. The result
 * is the workspace "default": the autosave saves it over the saved one, based on the revision it
 * knows (a change in another tab still asks). Returns false and changes nothing when `key` is no
 * longer the open session or its saved workspace has not loaded yet (that load would replace it).
 */
export function applyTemplate(key: string, result: BindResult): boolean {
  const { key: openKey, ctx } = useSessionStore.getState();
  if (openKey !== key || ctx === null || !workspaceLoaded(key)) return false;
  const titles = Object.fromEntries(result.workspace.views.map((v) => [v.id, v.title]));
  const ws = {
    ...result.workspace,
    name: DEFAULT_WORKSPACE,
    layout: applyRows(result.rows, titles),
  };
  useWorkspaceStore.getState().load(keepWorkspaceValid(ws, ctx));
  turnSavingOn(key);
  useWorkspaceStore.setState({ dirty: true });
  return true;
}
