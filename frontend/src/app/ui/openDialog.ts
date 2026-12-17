import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

/**
 * Shows a dialog in a React root of its own at the end of the body, for code that runs outside the
 * React tree (a menu item, the autosave). `render` gets the function that closes it; it is also
 * returned. Closing twice does nothing.
 */
export function openDialog(render: (close: () => void) => ReactNode): () => void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    root.render(null);
    // unmounting from inside one of the root's own event handlers is not allowed: do it after
    setTimeout(() => {
      root.unmount();
      host.remove();
    }, 0);
  };
  root.render(render(close));
  return close;
}
