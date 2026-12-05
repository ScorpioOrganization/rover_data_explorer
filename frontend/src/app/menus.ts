import { useMemo, useSyncExternalStore } from "react";
import type { MenuItem } from "./ui/Menu";

// Items of the header menus, registered by feature folders (register.ts).

export type HeaderMenuId = "newView" | "templates" | "export" | "help";

export interface HeaderMenuItem extends MenuItem {
  /** Position in the menu, lowest first. */
  order: number;
}

const EMPTY: readonly HeaderMenuItem[] = [];
let menus: Partial<Record<HeaderMenuId, readonly HeaderMenuItem[]>> = {};
const listeners = new Set<() => void>();

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

function setItems(menu: HeaderMenuId, items: readonly HeaderMenuItem[]): void {
  menus = { ...menus, [menu]: items };
  for (const l of listeners) l();
}

/**
 * Adds an item to a header menu; an item with the same id replaces the earlier one. Returns a
 * function that removes this registration again (tests); it does nothing once a later item with
 * the same id replaced it.
 */
export function registerMenuItem(menu: HeaderMenuId, item: HeaderMenuItem): () => void {
  const entry = { ...item };
  setItems(
    menu,
    [...(menus[menu] ?? EMPTY).filter((i) => i.id !== item.id), entry].sort(
      (a, b) => a.order - b.order,
    ),
  );
  return () => {
    const items = menus[menu] ?? EMPTY;
    if (!items.includes(entry)) return;
    setItems(
      menu,
      items.filter((i) => i !== entry),
    );
  };
}

/**
 * Items of a header menu sorted by order; re-renders when items are registered. The array is a
 * copy (stable until the menu changes), so a caller may sort or splice it.
 */
export function useMenuItems(menu: HeaderMenuId): HeaderMenuItem[] {
  const items = useSyncExternalStore(subscribe, () => menus[menu] ?? EMPTY);
  return useMemo(() => [...items], [items]);
}
