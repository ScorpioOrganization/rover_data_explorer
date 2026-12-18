import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "./IconButton";
import "./ui.css";

export type ChipTone = "default" | "accent" | "warn" | "error";

/**
 * A compact pill (shelf field, condition). Children are translated text or monospace field
 * names. With onRemove it shows an x; with onClick the body is a button.
 */
export function Chip(p: {
  children: ReactNode;
  tone?: ChipTone;
  onClick?: () => void;
  onRemove?: () => void;
  /** Accessible name of the body button, translated text. */
  label?: string;
  /** Accessible name of the x, translated text; default "Remove". */
  removeLabel?: string;
  /** The body button opens a dialog; the value says whether it is open. */
  expanded?: boolean;
  title?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const classes = ["rde-chip", `rde-chip-${p.tone ?? "default"}`, p.className]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={classes} title={p.title}>
      {p.onClick ? (
        <button
          type="button"
          className="rde-chip-body"
          aria-label={p.label}
          aria-haspopup={p.expanded === undefined ? undefined : "dialog"}
          aria-expanded={p.expanded}
          onClick={p.onClick}
        >
          {p.children}
        </button>
      ) : (
        <span className="rde-chip-body">{p.children}</span>
      )}
      {p.onRemove && (
        <IconButton
          icon="close"
          size={12}
          label={p.removeLabel ?? t("ui.remove")}
          className="rde-chip-remove"
          onClick={p.onRemove}
        />
      )}
    </span>
  );
}
