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

/** Adds an item to a header menu; an item with the same id replaces the earlier one. */
export function registerMenuItem(menu: HeaderMenuId, item: HeaderMenuItem): void {
  const items = [...(menus[menu] ?? EMPTY).filter((i) => i.id !== item.id), item].sort(
    (a, b) => a.order - b.order,
  );
  menus = { ...menus, [menu]: items };
  for (const l of listeners) l();
}

/**
 * Items of a header menu sorted by order; re-renders when items are registered. The array is a
 * copy (stable until the menu changes), so a caller may sort or splice it.
 */
export function useMenuItems(menu: HeaderMenuId): HeaderMenuItem[] {
  const items = useSyncExternalStore(subscribe, () => menus[menu] ?? EMPTY);
  return useMemo(() => [...items], [items]);
}
