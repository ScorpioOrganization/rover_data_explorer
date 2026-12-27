import { workspaceLoaded } from "../../app/persistence/loadState";
import { turnSavingOn } from "../../app/persistence/useWorkspacePersistence";
import { useSessionStore } from "../../app/stores/sessionStore";
import { DEFAULT_WORKSPACE, useWorkspaceStore } from "../../app/stores/workspaceStore";
import { maxPerRow } from "../../app/workspace/panelSize";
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
  // style.tabOf: the view whose tab this one is (docs/templates.md)
  const tabs: Record<string, string> = {};
  for (const v of result.workspace.views) {
    const host = (v.style as Record<string, unknown> | null)?.tabOf;
    if (typeof host === "string") tabs[v.id] = host;
  }
  const ws = {
    ...result.workspace,
    name: DEFAULT_WORKSPACE,
    layout: applyRows(result.rows, titles, tabs, maxPerRow()),
  };
  useWorkspaceStore.getState().load(ws);
  turnSavingOn(key);
  useWorkspaceStore.setState({ dirty: true });
  return true;
}
