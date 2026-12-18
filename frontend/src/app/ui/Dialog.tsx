import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useEscapeLayer } from "./escapeStack";
import { IconButton } from "./IconButton";
import "./ui.css";

/** The controls Tab can reach inside `root`, in document order. */
function tabbable(root: HTMLElement): HTMLElement[] {
  const sel =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(sel)).filter(
    (el) => el.tabIndex >= 0 && !el.closest("[inert]"),
  );
}

/**
 * A modal dialog over the page. Tab and Shift+Tab stay inside it; on close the focus goes back
 * to the control that had it before. `title` is translated text; `footer` usually holds the buttons.
 * Escape, the close button and a click on the backdrop call onClose.
 */
export function Dialog(p: {
  open: boolean;
  onClose(): void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  if (!p.open) return null;
  return <DialogPanel {...p} />;
}

function DialogPanel(p: {
  onClose(): void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  useEscapeLayer(true, p.onClose);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => before?.focus?.();
  }, []);

  return createPortal(
    <div
      className="rde-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) p.onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key !== "Tab" || !panel.current) return;
          const list = tabbable(panel.current);
          const first = list[0];
          const last = list[list.length - 1];
          if (!first || !last) {
            e.preventDefault();
            return;
          }
          const at = document.activeElement;
          if (e.shiftKey && (at === first || at === panel.current)) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && at === last) {
            e.preventDefault();
            first.focus();
          }
        }}
        className={["rde-dialog", p.className].filter(Boolean).join(" ")}
      >
        <header className="rde-dialog-header">
          <h2 id={titleId}>{p.title}</h2>
          <IconButton icon="close" label={t("ui.close")} onClick={p.onClose} />
        </header>
        <div className="rde-dialog-body">{p.children}</div>
        {p.footer && <footer className="rde-dialog-footer">{p.footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}
