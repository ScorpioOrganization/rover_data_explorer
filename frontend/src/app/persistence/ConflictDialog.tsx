// The question after a save was refused with 409 workspace_conflict: another tab or window saved
// the workspace of this session since this one loaded it. Saving stays off until the user
// chooses: load the saved copy (their changes) or save this one over it (mine).
import { createRoot } from "react-dom/client";
import { useTranslation } from "react-i18next";
import { Button, Dialog } from "../ui";

/**
 * Buttons Load theirs (onLoadTheirs) and Keep mine (onKeepMine); Escape, the close button and
 * the backdrop call onClose, which decides nothing.
 */
export function ConflictDialog(p: { onLoadTheirs(): void; onKeepMine(): void; onClose(): void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onClose={p.onClose}
      title={t("persistence.conflict.title")}
      footer={
        <>
          <Button onClick={p.onLoadTheirs}>{t("persistence.conflict.loadTheirs")}</Button>
          <Button variant="primary" onClick={p.onKeepMine}>
            {t("persistence.conflict.keepMine")}
          </Button>
        </>
      }
    >
      <p>{t("persistence.conflict.text")}</p>
      <p>{t("persistence.conflict.choice")}</p>
    </Dialog>
  );
}

/**
 * Shows ConflictDialog in a root of its own at the end of the body (the autosave that opens it
 * runs outside the React tree). The dialog closes on every button, then runs its callback.
 * Returns a function that closes it without a choice (the session closed).
 */
export function openConflictDialog(p: {
  onLoadTheirs(): void;
  onKeepMine(): void;
  onClose(): void;
}): () => void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    root.render(null);
    // unmounting from inside one of the root's own event handlers is not allowed: do it after
    setTimeout(() => {
      root.unmount();
      host.remove();
    }, 0);
  };
  const then = (f: () => void) => () => {
    close();
    f();
  };
  root.render(
    <ConflictDialog
      onLoadTheirs={then(p.onLoadTheirs)}
      onKeepMine={then(p.onKeepMine)}
      onClose={then(p.onClose)}
    />,
  );
  return close;
}
