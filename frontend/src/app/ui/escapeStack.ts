import { useEffect, useLayoutEffect, useRef, useState } from "react";

// Open layers (popovers, menus, dialogs, drawers). Escape closes the innermost one only: the one
// activated last, where a child that activates in the same render as its parent counts as later
// (order numbers are handed out while rendering, parents before children).
interface Layer {
  order: number;
  close: { current: () => void };
}

const layers = new Set<Layer>();
let nextOrder = 0;

function takeOrder(): number {
  nextOrder += 1;
  return nextOrder;
}

/**
 * True for a search with text that clears it on Escape by itself (attribute data-escape-clears):
 * the layers wait for the next Escape.
 */
function clearsItself(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement && "escapeClears" in target.dataset && target.value !== ""
  );
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== "Escape" || layers.size === 0 || clearsItself(e.target)) return;
  let top: Layer | undefined;
  for (const layer of layers) if (!top || layer.order > top.order) top = layer;
  e.preventDefault();
  e.stopImmediatePropagation();
  top?.close.current();
}

function attach(layer: Layer) {
  if (layers.size === 0) window.addEventListener("keydown", onKeyDown, true);
  layers.add(layer);
}

function detach(layer: Layer) {
  layers.delete(layer);
  if (layers.size === 0) window.removeEventListener("keydown", onKeyDown, true);
}

/**
 * While `active`, Escape calls `close`; with several active layers the innermost closes first. A
 * search with text and the attribute data-escape-clears gets the key instead.
 */
export function useEscapeLayer(active: boolean, close: () => void): void {
  const [seen, setSeen] = useState(() => ({ active, order: active ? takeOrder() : 0 }));
  if (seen.active !== active) setSeen({ active, order: active ? takeOrder() : 0 });

  const latest = useRef(close);
  useLayoutEffect(() => {
    latest.current = close;
  });

  const order = seen.order;
  useEffect(() => {
    if (!active) return;
    const layer: Layer = { order, close: latest };
    attach(layer);
    return () => detach(layer);
  }, [active, order]);
}
