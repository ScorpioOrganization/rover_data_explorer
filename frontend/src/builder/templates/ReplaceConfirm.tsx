// The question before a template or an imported workspace replaces what is open (owner decision
// O1 of 2026-12-11: Export / Replace / Cancel).
import { useTranslation } from "react-i18next";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { Button } from "../../app/ui/Button";
import { Dialog } from "../../app/ui/Dialog";
import { openDialog } from "../../app/ui/openDialog";

/** What the user would lose: the open views (with any conditions), or conditions alone. */
export type Replaced = "views" | "conditions";

/** What replacing the workspace of the open session removes now; null when it is empty. */
export function replacedContent(): Replaced | null {
  const { views, conditions } = useWorkspaceStore.getState();
  if (Object.keys(views).length > 0) return "views";
  return conditions.length > 0 ? "conditions" : null;
}

export interface ReplaceConfirmProps {
  open: boolean;
  /** null: nothing is open (only the line about the saved workspace, and nothing to export). */
  replaced: Replaced | null;
  /** The saved workspace could not be read; replacing saves over it. */
  savingOff?: boolean;
  onExport(): void;
  onReplace(): void;
  onCancel(): void;
}

export function ReplaceConfirm(p: ReplaceConfirmProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={p.open}
      onClose={p.onCancel}
      title={t("template_dialog.replace_title")}
      footer={
        <>
          <Button onClick={p.onCancel}>{t("template_dialog.cancel")}</Button>
          <Button onClick={p.onReplace}>{t("template_dialog.replace")}</Button>
          {p.replaced !== null && (
            <Button variant="primary" onClick={p.onExport}>
              {t("template_dialog.export_first")}
            </Button>
          )}
        </>
      }
    >
      {p.replaced !== null && (
        <p>
          {p.replaced === "views"
            ? t("template_dialog.replace_confirm")
            : t("template_dialog.replace_conditions")}
        </p>
      )}
      {p.savingOff && <p>{t("template_dialog.saving_off")}</p>}
    </Dialog>
  );
}

/**
 * Asks from outside the React tree. Export runs `onExport`, then `onReplace`; Cancel and Escape
 * run nothing.
 */
export function openReplaceConfirm(p: {
  replaced: Replaced;
  onExport(): void;
  onReplace(): void;
}): () => void {
  return openDialog((close) => (
    <ReplaceConfirm
      open
      replaced={p.replaced}
      onCancel={close}
      onReplace={() => {
        close();
        p.onReplace();
      }}
      onExport={() => {
        close();
        p.onExport();
        p.onReplace();
      }}
    />
  ));
}
