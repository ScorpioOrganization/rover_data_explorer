import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * The shortcuts of the app, with the catalog key of their name (keyboard.json). The help lists
 * them. Mod is Ctrl, or Cmd on a Mac.
 */
export const SHORTCUTS = [
  { combo: "Space", label: "keyboard.playPause" },
  { combo: "ArrowLeft", label: "keyboard.stepBack" },
  { combo: "ArrowRight", label: "keyboard.stepForward" },
  { combo: "Mod+K", label: "keyboard.search" },
  { combo: "N", label: "keyboard.newView" },
  { combo: "?", label: "keyboard.help" },
  { combo: "Alt+ArrowUp", label: "keyboard.chipUp" },
  { combo: "Alt+ArrowDown", label: "keyboard.chipDown" },
  { combo: "Escape", label: "keyboard.close" },
] as const;

/** True while focus is in a text field, where plain keys belong to the field. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select")) return true;
  const editable = target.closest("[contenteditable]");
  return editable !== null && editable.getAttribute("contenteditable") !== "false";
}

/** True for Space or Enter on a focused button, which that key already clicks. */
function isButtonActivation(e: KeyboardEvent): boolean {
  if (e.key !== " " && e.code !== "Space" && e.key !== "Enter") return false;
  return e.target instanceof Element && e.target.closest("button") !== null;
}

/** True while the key goes to an open popover (a menu, a form, a picker), not to the page. */
export function inPopover(e: KeyboardEvent): boolean {
  return e.target instanceof Element && e.target.closest(".rde-popover") !== null;
}

/**
 * Whether a key event matches a combo such as "Space", "ArrowLeft", "Mod+K" or "Shift+N".
 * Modifiers are Mod (Ctrl or Cmd), Ctrl, Meta (or Cmd), Alt and Shift; Ctrl, Cmd and Alt must
 * match exactly. Shift must match exactly for named keys; for a single character it is only
 * checked when the combo names it (so "?" works on every layout).
 */
export function matchesCombo(combo: string, e: KeyboardEvent): boolean {
  const parts = combo.split("+");
  const key = parts.pop() ?? "";
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  const wantMod = mods.has("mod");
  const wantCtrl = mods.has("ctrl");
  const wantMeta = mods.has("meta") || mods.has("cmd");
  if (wantMod) {
    if (!(e.ctrlKey || e.metaKey)) return false;
    if ((e.ctrlKey && e.metaKey) !== (wantCtrl && wantMeta)) return false;
  } else if (e.ctrlKey !== wantCtrl || e.metaKey !== wantMeta) {
    return false;
  }
  if (e.altKey !== mods.has("alt")) return false;
  const single = key.length === 1;
  if (mods.has("shift") ? !e.shiftKey : !single && e.shiftKey) return false;
  if (key === "Space") return e.key === " " || e.code === "Space";
  if (single) return sameLetter(key, e);
  return e.key === key;
}

/**
 * Whether the event is the single character `key`. A letter also matches by its physical key
 * (`e.code` "KeyK") when the layout types a non Latin letter there (Cyrillic, Greek), so Mod+K
 * works on those layouts; a Latin layout keeps its own letters (Dvorak "t" on KeyK is "t").
 */
function sameLetter(key: string, e: KeyboardEvent): boolean {
  if (e.key.toLowerCase() === key.toLowerCase()) return true;
  const latin = /^[a-z]$/i;
  return latin.test(key) && !latin.test(e.key) && e.code === `Key${key.toUpperCase()}`;
}

/**
 * Calls `handler` on a keydown matching `combo` anywhere in the page. Ignored while focus is in
 * an input, textarea, select or contenteditable unless `allowInInputs`, and for Space or Enter on
 * a focused button (the key clicks the button). Escape layers
 * (useEscapeLayer) take Escape first.
 */
export function useShortcut(
  combo: "Space" | "ArrowLeft" | "ArrowRight" | "Mod+K" | "Escape" | string,
  handler: (e: KeyboardEvent) => void,
  opts?: { allowInInputs?: boolean; enabled?: boolean },
): void {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  const enabled = opts?.enabled ?? true;
  const allowInInputs = opts?.allowInInputs ?? false;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!matchesCombo(combo, e)) return;
      if (!allowInInputs && (isTyping(e.target) || isButtonActivation(e))) return;
      latest.current(e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [combo, enabled, allowInInputs]);
}
