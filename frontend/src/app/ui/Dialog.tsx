import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useEscapeLayer } from "./escapeStack";
import { IconButton } from "./IconButton";
import "./ui.css";

/**
 * A modal dialog over the page. `title` is translated text; `footer` usually holds the buttons.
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
