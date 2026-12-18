import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "./IconButton";
import { Menu, type MenuItem } from "./Menu";
import "./ui.css";

/**
 * A button with a main action and an expand part that lists more actions. `label` is an i18n key
 * (like MenuItem.label).
 */
export function SplitButton(p: {
  label: string;
  onClick(): void;
  items: MenuItem[];
  testId?: string;
  /** The main part cannot be clicked; the menu shows what its items say. */
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  return (
    <div ref={group} className="rde-split-button" data-testid={p.testId}>
      <button
        type="button"
        className="rde-button rde-button-primary"
        disabled={p.disabled}
        onClick={p.onClick}
      >
        {t(p.label)}
      </button>
      <IconButton
        icon="chevron-down"
        label={t("ui.more")}
        className="rde-split-expand"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      />
      <Menu
        items={p.items}
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={group}
        align="end"
      />
    </div>
  );
}
