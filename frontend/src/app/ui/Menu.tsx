import { useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "./icons";
import { Popover } from "./Popover";
import "./ui.css";

export interface MenuItem {
  id: string;
  /** i18n key */
  label: string;
  icon?: IconName;
  disabled?: boolean;
  /** i18n key: why the item is disabled, or a short explanation */
  hint?: string;
  run(): void;
}

/**
 * A list of actions in a popover below `anchorRef`. Up and Down move between items, Enter runs
 * one, Escape closes. Running an item closes the menu first.
 */
export function Menu(p: {
  items: MenuItem[];
  open: boolean;
  onClose(): void;
  anchorRef: RefObject<HTMLElement | null>;
  /** Accessible name, translated text. */
  label?: string;
  align?: "start" | "end";
}) {
  return (
    <Popover
      open={p.open}
      onClose={p.onClose}
      anchorRef={p.anchorRef}
      role="menu"
      label={p.label}
      align={p.align}
      autoFocus={false}
      className="rde-menu"
      onKeyDown={moveFocus}
    >
      <MenuItems items={p.items} onClose={p.onClose} />
    </Popover>
  );
}

// Up, Down, Home and End move the focus between the items of the menu.
function moveFocus(e: React.KeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")];
  if (items.length === 0) return;
  const current = items.indexOf(document.activeElement as HTMLElement);
  let next: number;
  if (e.key === "ArrowDown") next = current + 1;
  else if (e.key === "ArrowUp") next = current < 0 ? -1 : current - 1;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = -1;
  else return;
  e.preventDefault();
  items[(next + items.length) % items.length]?.focus();
}

function MenuItems(p: { items: MenuItem[]; onClose(): void }) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);

  // Focus the first item when the menu opens.
  useEffect(() => {
    list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, []);

  return (
    <div ref={list} className="rde-menu-items">
      {p.items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          tabIndex={-1}
          aria-disabled={item.disabled ? "true" : undefined}
          className="rde-menu-item"
          onClick={() => {
            if (item.disabled) return;
            p.onClose();
            item.run();
          }}
        >
          <span className="rde-menu-icon">{item.icon && <Icon name={item.icon} />}</span>
          <span className="rde-menu-label">{t(item.label)}</span>
          {item.hint && <span className="rde-menu-hint">{t(item.hint)}</span>}
        </button>
      ))}
    </div>
  );
}
