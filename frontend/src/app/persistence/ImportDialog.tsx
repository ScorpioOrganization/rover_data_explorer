// The question before an import that does not fit the open session: topics the session does not
// have, conditions on them and parts of the file left out. Importing replaces the workspace. While
// saving is off (the saved workspace could not be read) it also asks whether to save the import.
import { createRoot } from "react-dom/client";
import { useTranslation } from "react-i18next";
import { describeCondition } from "../../conditions/describe";
import type { SchemaContext } from "../../model/schemaContext";
import { Button, Dialog } from "../ui";
import type { ImportResult } from "./importWorkspace";

export type ImportOk = Extract<ImportResult, { ok: true }>;

/**
 * With `onImportUnsaved` (saving is off) the buttons are Cancel, Import without saving
 * (onImportUnsaved) and Import and save (onImport); else Cancel and Import anyway (onImport).
 */
export function ImportDialog(p: {
  result: ImportOk;
  ctx: SchemaContext | null;
  onImport(): void;
  onImportUnsaved?: () => void;
  onCancel(): void;
}) {
  const { t } = useTranslation();
  const { result } = p;
  const ws = result.workspace;
  const all = [...ws.conditions, ...ws.views.flatMap((v) => v.filters)];
  const broken = result.brokenConditions.flatMap((id) => all.filter((c) => c.id === id));
  return (
    <Dialog
      open
      onClose={p.onCancel}
      title={t("persistence.import.title")}
      footer={
        <>
          <Button onClick={p.onCancel}>{t("persistence.import.cancel")}</Button>
          {p.onImportUnsaved && (
            <Button onClick={p.onImportUnsaved}>{t("persistence.import.importOnly")}</Button>
          )}
          <Button variant="primary" onClick={p.onImport}>
            {p.onImportUnsaved
              ? t("persistence.import.importAndSave")
              : t("persistence.import.anyway")}
          </Button>
        </>
      }
    >
      <p>{t("persistence.import.replaces")}</p>
      {p.onImportUnsaved && <p>{t("persistence.import.savingOff")}</p>}
      {result.missingEntries.length > 0 && (
        <p>{t("persistence.import.missingTopics", { topics: result.missingEntries.join(", ") })}</p>
      )}
      {broken.length > 0 && (
        <>
          <p>{t("persistence.import.brokenConditions")}</p>
          <ul>
            {broken.map((c, i) => (
              <li key={`${c.id}-${i}`}>{describeCondition(c, p.ctx)}</li>
            ))}
          </ul>
        </>
      )}
      {result.dropped.length > 0 && (
        <>
          <p>{t("persistence.import.dropped")}</p>
          <ul>
            {result.dropped.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </>
      )}
    </Dialog>
  );
}

/**
 * Shows ImportDialog in a root of its own at the end of the body (the menu item that opens it
 * runs outside the React tree); `onImport` runs after Import anyway (or Import and save),
 * `onImportUnsaved` after Import without saving (offered only when given); the dialog closes on
 * every button.
 */
export function openImportDialog(
  result: ImportOk,
  ctx: SchemaContext | null,
  onImport: () => void,
  onImportUnsaved?: () => void,
): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const close = () => {
    root.render(null);
    // unmounting from inside one of the root's own event handlers is not allowed: do it after
    setTimeout(() => {
      root.unmount();
      host.remove();
    }, 0);
  };
  root.render(
    <ImportDialog
      result={result}
      ctx={ctx}
      onCancel={close}
      onImport={() => {
        close();
        onImport();
      }}
      onImportUnsaved={
        onImportUnsaved &&
        (() => {
          close();
          onImportUnsaved();
        })
      }
    />,
  );
}
