import i18n from "../../i18n";
import "./ui.css";

export type ToastKind = "info" | "warn" | "error";

// Toasts live outside the React tree in one container at the end of the body, so any code can
// show one without a provider in the shell.
const SHOW_MS: Record<ToastKind, number> = { info: 4000, warn: 6000, error: 8000 };

function container(): HTMLElement {
  let box = document.querySelector<HTMLElement>(".rde-toasts");
  if (!box) {
    box = document.createElement("div");
    box.className = "rde-toasts";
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

/** Shows a short message (already translated) at the bottom of the page. */
export function showToast(message: string, kind: ToastKind = "info"): void {
  const toast = document.createElement("div");
  toast.className = `rde-toast rde-toast-${kind}`;
  toast.setAttribute("role", kind === "error" ? "alert" : "status");
  const text = document.createElement("span");
  text.textContent = message;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "rde-icon-button";
  close.appendChild(crossIcon());
  close.setAttribute("aria-label", i18n.t("ui.close"));
  const remove = () => toast.remove();
  close.addEventListener("click", remove);
  toast.append(text, close);
  container().appendChild(toast);
  setTimeout(remove, SHOW_MS[kind]);
}

const api = { show: showToast };

/** Access to toasts: show(message already translated, kind). */
export function useToast(): {
  show(msg: string, kind?: "info" | "warn" | "error"): void;
} {
  return api;
}
