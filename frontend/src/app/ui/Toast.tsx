import i18n from "../../i18n";
import "./ui.css";

export type ToastKind = "info" | "warn" | "error";

// Toasts live outside the React tree in one container at the end of the body, so any code can
// show one without a provider in the shell.
const SHOW_MS: Record<ToastKind, number> = { info: 4000, warn: 6000, error: 8000 };

/**
 * The region the toasts go into, created empty (main.tsx calls this at start) with
 * aria-live="polite": a screen reader announces what is added to a live region that existed
 * before, not always one inserted already filled. Returns the existing region when there is one.
 */
export function mountToasts(): HTMLElement {
  let box = document.querySelector<HTMLElement>(".rde-toasts");
  if (!box) {
    box = document.createElement("div");
    box.className = "rde-toasts";
    box.setAttribute("aria-live", "polite");
    document.body.appendChild(box);
  }
  return box;
}

// A small x drawn as SVG (the toast is plain DOM, so no lucide component here).
function crossIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M18 6 6 18M6 6l12 12");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("fill", "none");
  svg.appendChild(path);
  return svg;
}

/** A toast on the page. */
export interface Toast {
  close(): void;
  /** False once it was closed or its time is over. */
  readonly open: boolean;
}

/** What a toast offers to do (label already translated); the toast closes when it is chosen. */
export interface ToastAction {
  label: string;
  run(): void;
}

/**
 * Shows a short message (already translated) at the bottom of the page. One with an `action` stays
 * until it is closed, so there is time to choose it.
 */
export function showToast(message: string, kind: ToastKind = "info", action?: ToastAction): Toast {
  const toast = document.createElement("div");
  toast.className = `rde-toast rde-toast-${kind}`;
  toast.dataset.testid = "toast";
  // an error is an alert (announced at once); the others are read by the polite region
  if (kind === "error") toast.setAttribute("role", "alert");
  const text = document.createElement("span");
  text.textContent = message;
  toast.append(text);
  const remove = () => toast.remove();
  if (action) {
    const act = document.createElement("button");
    act.type = "button";
    act.className = "rde-button rde-button-default";
    act.textContent = action.label;
    act.addEventListener("click", () => {
      remove();
      action.run();
    });
    toast.append(act);
  } else {
    setTimeout(remove, SHOW_MS[kind]);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.className = "rde-icon-button";
  close.appendChild(crossIcon());
  close.setAttribute("aria-label", i18n.t("ui.close"));
  close.addEventListener("click", remove);
  toast.append(close);
  mountToasts().appendChild(toast);
  return {
    close: remove,
    get open() {
      return toast.isConnected;
    },
  };
}

const api = {
  show(msg: string, kind?: ToastKind): void {
    showToast(msg, kind);
  },
};

/** Access to toasts: show(message already translated, kind). */
export function useToast(): typeof api {
  return api;
}
