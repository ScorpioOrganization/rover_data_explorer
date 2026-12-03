import { useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useEscapeLayer } from "./escapeStack";
import { IconButton } from "./IconButton";
import "./ui.css";

/**
 * A side sheet at the right edge of the page (raw record, help sheet). `title` is translated
 * text. Not modal: the page stays usable; Escape and the close button call onClose.
 */
export function Drawer(p: {
  open: boolean;
  onClose(): void;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  useEscapeLayer(p.open, p.onClose);
  if (!p.open) return null;
  return createPortal(
    <aside
      role="dialog"
      aria-labelledby={titleId}
      className={["rde-drawer", p.className].filter(Boolean).join(" ")}
    >
      <header className="rde-drawer-header">
        <h2 id={titleId}>{p.title}</h2>
        <IconButton icon="close" label={t("ui.close")} onClick={p.onClose} />
      </header>
      <div className="rde-drawer-body">{p.children}</div>
    </aside>,
    document.body,
  );
}
