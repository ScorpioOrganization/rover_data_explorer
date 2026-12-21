import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useEscapeLayer } from "./escapeStack";
import "./ui.css";

// Pointer events that started inside a popover, nested popovers included: React events bubble
// through portals along the component tree, so an inner popover marks the event for every outer
// one before the document listener below sees it.
const insideEvents = new WeakSet<Event>();

export interface PopoverProps {
  open: boolean;
  onClose(): void;
  /** Element the popover is placed below; clicks on it do not count as outside. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Accessible name, translated text. */
  label?: string;
  /** Id of the element naming the popover, instead of `label`. */
  labelledBy?: string;
  role?: "dialog" | "menu" | "listbox";
  /** Horizontal alignment with the anchor. */
  align?: "start" | "end";
  className?: string;
  /**
   * Focus the popover when it opens (default true): the element inside it with the attribute
   * data-popover-focus (the search of a FieldPicker), else the panel. A menu focuses its first item.
   */
  autoFocus?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

const GAP = 4;

/**
 * Floating panel next to an anchor and inside the window, rendered in a portal. Escape (innermost first) and a pointer
 * press outside close it; focus returns to the anchor.
 */
export function Popover(p: PopoverProps) {
  if (!p.open) return null;
  return <PopoverPanel {...p} />;
}

function PopoverPanel(p: PopoverProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const { onClose, anchorRef, align = "start", autoFocus = true } = p;

  useEscapeLayer(true, onClose);

  useLayoutEffect(() => {
    const place = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      const own = panel.current?.getBoundingClientRect();
      if (!anchor || !own) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = align === "end" ? anchor.right - own.width : anchor.left;
      left = Math.max(GAP, Math.min(left, vw - own.width - GAP));
      let top = anchor.bottom + GAP;
      if (top + own.height > vh && anchor.top - own.height - GAP >= 0) {
        top = anchor.top - own.height - GAP;
      }
      // no room on either side: over the anchor, inside the window
      top = Math.max(GAP, Math.min(top, vh - own.height - GAP));
      setPos({ top, left });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    // The content may grow or shrink while it is open (a form that shows more inputs, a list that
    // is searched): it stays where it is, moved only as far as the window asks.
    const fit = () => {
      const own = panel.current?.getBoundingClientRect();
      if (!own) return;
      const inside = (at: number, size: number, room: number) =>
        Math.max(GAP, Math.min(at, room - size - GAP));
      setPos((at) => {
        if (!at) return at;
        const top = inside(at.top, own.height, window.innerHeight);
        const left = inside(at.left, own.width, window.innerWidth);
        return top === at.top && left === at.left ? at : { top, left };
      });
    };
    const grown = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    if (panel.current) grown?.observe(panel.current);
    return () => {
      grown?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchorRef, align]);

  const latestClose = useRef(onClose);
  useLayoutEffect(() => {
    latestClose.current = onClose;
  });

  useEffect(() => {
    const anchor = anchorRef.current;
    const el = panel.current;
    if (autoFocus) (el?.querySelector<HTMLElement>("[data-popover-focus]") ?? el)?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (insideEvents.has(e)) return;
      if (e.target instanceof Node && anchor?.contains(e.target)) return;
      latestClose.current();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      // Back to the anchor unless the user already moved focus elsewhere.
      const active = document.activeElement;
      if (!active || active === document.body || el?.contains(active)) anchor?.focus();
    };
  }, [anchorRef, autoFocus]);

  return createPortal(
    <div
      ref={panel}
      role={p.role ?? "dialog"}
      aria-label={p.label}
      aria-labelledby={p.labelledBy}
      tabIndex={-1}
      className={["rde-popover", p.className].filter(Boolean).join(" ")}
      // not hidden before it has its place: a browser gives a hidden element no focus, and the focus
      // is set before the second render
      style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, opacity: 0 }}
      onPointerDown={(e) => insideEvents.add(e.nativeEvent)}
      onKeyDown={p.onKeyDown}
    >
      {p.children}
    </div>,
    document.body,
  );
}
