// The header Export menu: the exporters of the selected view, then "Export workspace (JSON)" and
// "Import workspace".
import { openReplaceConfirm, replacedContent } from "../../builder/templates/ReplaceConfirm";
import { queryClient } from "../../data/queryClient";
import i18n from "../../i18n";
import { i18nKey } from "../../i18n/keys";
import type { SessionSummary } from "../../model/generated/SessionSummary";
import type { Workspace } from "../../model/generated/Workspace";
import { runExporter } from "../../views/exporters";
import { getViewType } from "../../views/registry";
import type { Exporter } from "../../views/types";
import { registerMenuItem, type HeaderMenuItem } from "../menus";
import { SESSIONS_QUERY_KEY } from "../sessions/useSessions";
import { useSessionStore } from "../stores/sessionStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { downloadBlob } from "../ui/download";
import { showToast } from "../ui/Toast";
import { openImportDialog } from "./ImportDialog";
import { importWorkspace, workspaceFileName, type ImportResult } from "./importWorkspace";
import { closeWhenLeft, workspaceLoaded } from "./loadState";
import { turnSavingOn, workspaceSavingOff } from "./useWorkspacePersistence";

/**
 * Largest workspace file an import reads, in bytes: the server's request body limit
 * (`MAX_BODY_BYTES` of rde-server, docs/api.md), so an imported workspace can be saved (a
 * workspace is a few KiB to a few 100 KiB).
 */
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

type ExporterId = Exporter<never>["id"];

/** Menu order of the view exporters (10, 11, ...) and of the workspace items. */
const VIEW_ORDER = 10;
const EXPORT_WORKSPACE_ORDER = 100;
const IMPORT_WORKSPACE_ORDER = 110;

/** The items shown, disabled, while no view is selected. */
const USUAL_EXPORTERS: { id: ExporterId; label: string }[] = [
  { id: "png", label: i18nKey.t("views.export.png") },
  { id: "svg", label: i18nKey.t("views.export.svg") },
  { id: "csv", label: i18nKey.t("views.export.csv") },
  { id: "json", label: i18nKey.t("views.export.json") },
];

/** Name of the open session from the session list, else its key. */
function sessionName(key: string): string {
  const list = queryClient.getQueryData<SessionSummary[]>(SESSIONS_QUERY_KEY);
  return list?.find((s) => s.key === key)?.name ?? key;
}

/**
 * Downloads the workspace of the open session as pretty printed JSON (toWorkspace()). Refused with
 * a toast while the saved workspace loads into an empty one: the file would hold no views. After a
 * failed load what is on screen is exported, also while a Retry waits for its answer.
 */
export function exportWorkspace(): void {
  const key = useSessionStore.getState().key;
  if (key === null) return;
  if (!workspaceLoaded(key) && replacedContent() === null) {
    showToast(i18n.t("persistence.import.notReady"), "warn");
    return;
  }
  const ws = useWorkspaceStore.getState().toWorkspace(key);
  const blob = new Blob([JSON.stringify(ws, null, 2)], { type: "application/json" });
  downloadBlob(blob, workspaceFileName(sessionName(key)));
}

/**
 * Replaces the workspace by an imported one, if `key` is still the open session; marked changed,
 * so the autosave stores it as "default". `save` turns saving on when it is off (the user chose
 * to replace a saved workspace that could not be read). False when nothing was imported: another
 * session is open, or this one was opened again and its saved workspace has not loaded.
 */
function applyImport(key: string, ws: Workspace, save: boolean): boolean {
  if (useSessionStore.getState().key !== key || !workspaceLoaded(key)) return false;
  const store = useWorkspaceStore.getState();
  store.load(ws);
  if (save) turnSavingOn(key);
  useWorkspaceStore.setState({ dirty: true });
  return true;
}

function errorMessage(r: Extract<ImportResult, { ok: false }>): string {
  switch (r.error) {
    case "not_json":
      return i18n.t("persistence.import.notJson");
    case "not_workspace":
      return i18n.t("persistence.import.notWorkspace");
    case "unsupported_version":
      return i18n.t("persistence.import.unsupportedVersion", { found: r.found ?? "?" });
  }
}

/**
 * Imports a workspace file into the open session: a file that does not fit (missing topics,
 * conditions on them, unreadable parts) asks first (ImportDialog), and so does any other that
 * replaces open views or conditions (ReplaceConfirm); else it is imported at once. A toast says it
 * is done. The question closes when the session is left. Refusals show a toast; nothing rejects.
 */
export async function importWorkspaceFile(file: File): Promise<void> {
  const { key, schema, ctx } = useSessionStore.getState();
  if (key === null || schema === null) return;
  // the first load of the saved workspace would replace an import made before it answers
  if (!workspaceLoaded(key)) {
    showToast(i18n.t("persistence.import.notReady"), "warn");
    return;
  }
  if (file.size > MAX_IMPORT_BYTES) {
    showToast(
      i18n.t("persistence.import.tooLarge", { mib: MAX_IMPORT_BYTES / 1024 / 1024 }),
      "error",
    );
    return;
  }
  let text: string;
  try {
    text = await file.text();
  } catch {
    showToast(i18n.t("persistence.import.readFailed"), "error");
    return;
  }
  if (!workspaceLoaded(key)) return; // the session was left meanwhile
  const result = importWorkspace(text, schema, key);
  if (!result.ok) {
    showToast(errorMessage(result), "error");
    return;
  }
  const fits =
    result.missingEntries.length === 0 &&
    result.brokenConditions.length === 0 &&
    result.dropped.length === 0;
  const ws = result.workspace;
  if (workspaceSavingOff(key)) {
    // the saved workspace could not be read: saving the import replaces it, so ask
    const close = openImportDialog(
      result,
      ctx,
      () => applyImport(key, ws, true),
      () => {
        if (applyImport(key, ws, false)) {
          showToast(i18n.t("persistence.import.notSaved"), "warn");
        }
      },
    );
    closeWhenLeft(key, close);
  } else if (fits) {
    const apply = () => {
      if (applyImport(key, ws, true)) showToast(i18n.t("persistence.import.done"));
    };
    const replaced = replacedContent();
    if (replaced === null) apply();
    else {
      const exportThis = () => {
        if (useSessionStore.getState().key === key) exportWorkspace();
      };
      closeWhenLeft(key, openReplaceConfirm({ replaced, onExport: exportThis, onReplace: apply }));
    }
  } else {
    closeWhenLeft(
      key,
      openImportDialog(result, ctx, () => applyImport(key, ws, true)),
    );
  }
}

/** Opens the browser's file picker for a workspace file, then imports it. */
function chooseImportFile(): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) void importWorkspaceFile(file);
  });
  input.click();
}

/** The items for the selected view's kind (null: no view selected). */
function exportMenuItems(selected: { id: string; kind: Parameters<typeof getViewType>[0] } | null) {
  const exporters = selected
    ? (getViewType(selected.kind)?.exporters ?? []).map((e) => ({ id: e.id, label: e.label }))
    : USUAL_EXPORTERS;
  const items: HeaderMenuItem[] = exporters.map((e, i) => ({
    id: `export.view.${e.id}`,
    order: VIEW_ORDER + i,
    label: e.label,
    icon: "export",
    disabled: selected === null,
    hint: selected === null ? i18nKey.t("persistence.export.noView") : undefined,
    run: () => {
      const id = useWorkspaceStore.getState().selectedViewId;
      if (id !== null) void runExporter(id, e.id);
    },
  }));
  items.push(
    {
      id: "export.workspace",
      order: EXPORT_WORKSPACE_ORDER,
      label: i18nKey.t("persistence.export.workspace"),
      run: exportWorkspace,
    },
    {
      id: "import.workspace",
      order: IMPORT_WORKSPACE_ORDER,
      label: i18nKey.t("persistence.import.menu"),
      run: chooseImportFile,
    },
  );
  return items;
}

/**
 * Registers the Export menu items and keeps the view exporters in step with the selected view
 * (its kind's exporters, or the usual ones disabled without a selection). Returns a function
 * that removes the items and stops following the selection (tests).
 */
export function registerExportMenu(): () => void {
  let removers: (() => void)[] = [];
  let shown: string | undefined;
  const update = () => {
    const { selectedViewId, views } = useWorkspaceStore.getState();
    const spec = selectedViewId === null ? undefined : views[selectedViewId];
    const selected = spec ? { id: spec.id, kind: spec.kind } : null;
    const signature = selected ? selected.kind : "";
    if (signature === shown) return;
    shown = signature;
    for (const remove of removers) remove();
    removers = exportMenuItems(selected).map((item) => registerMenuItem("export", item));
  };
  update();
  const unsubscribe = useWorkspaceStore.subscribe(update);
  return () => {
    unsubscribe();
    for (const remove of removers) remove();
    removers = [];
  };
}
