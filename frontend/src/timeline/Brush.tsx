// The window brush on the axis row of the timeline.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../app/stores/timeStore";
import type { Interval } from "../model/generated/Interval";
import type { TimeScale } from "./scale";

/** A press this close (px) to a window edge drags that edge. */
const EDGE_PX = 6;
/** A press that moves less than this (px) before release is a click (moves the playhead). */
const CLICK_PX = 3;

type DragKind = "move" | "left" | "right" | "new";

interface Drag {
  kind: DragKind;
  /** px where the press started. */
  startX: number;
  /** Left of the axis on the screen (clientX of px 0). */
  left: number;
  /** The window when the press started. */
  window: Interval | null;
  moved: boolean;
}

/**
 * What a press at px does with the window [x0, x1]. Inside a window of the whole session (`full`,
 * the state after init and after a reset) a press draws a new window, as moving it could not
 * change anything; its edges still resize.
 */
function kindAt(px: number, x0: number, x1: number, full: boolean): DragKind {
  const nearLeft = Math.abs(px - x0) <= EDGE_PX;
  const nearRight = Math.abs(px - x1) <= EDGE_PX;
  // both edges near (a narrow window): the closer one
  if (nearLeft && nearRight) return Math.abs(px - x0) < Math.abs(px - x1) ? "left" : "right";
  if (nearLeft) return "left";
  if (nearRight) return "right";
  return px > x0 && px < x1 && !full ? "move" : "new";
}

/**
 * The window a drag from d.startX to px gives. Times are clamped to the axis first, so an edge
 * dragged past the session end or start stops there and the other edge stays (the store would
 * otherwise shift an over-long window back inside, keeping its width).
 */
function dragged(d: Drag, px: number, s: TimeScale): Interval {
  const clamp = (ns: number) => Math.min(Math.max(ns, s.t0), s.t1);
  const t = clamp(s.t(px));
  const w = d.window;
  if (d.kind === "new" || !w) {
    const a = clamp(s.t(d.startX));
    return { t0_ns: Math.min(a, t), t1_ns: Math.max(a, t) };
  }
  if (d.kind === "left") return { t0_ns: Math.min(t, w.t1_ns), t1_ns: Math.max(t, w.t1_ns) };
  if (d.kind === "right") return { t0_ns: Math.min(w.t0_ns, t), t1_ns: Math.max(w.t0_ns, t) };
  // move: shifted by the drag distance, kept inside the axis with its width
  const width = w.t1_ns - w.t0_ns;
  let t0 = w.t0_ns + (t - s.t(d.startX));
  t0 = Math.min(Math.max(t0, s.t0), s.t1 - width);
  return { t0_ns: t0, t1_ns: t0 + width };
}

/**
 * The time window as a band on the axis row, `height` px high. Drag inside moves the window, drag
 * an edge resizes it, drag outside draws a new one; the window is set on release. A click without
 * a drag moves the playhead; a double click resets the window to the whole session.
 */
export function Brush(p: { scale: TimeScale; height: number }) {
  const { t } = useTranslation();
  const current = useTimeStore((s) => s.window);
  const [draft, setDraft] = useState<Interval | null>(null);
  const drag = useRef<Drag | null>(null);
  const detach = useRef<(() => void) | null>(null);
  const { scale } = p;

  // a drag still running when the brush unmounts
  useEffect(() => () => detach.current?.(), []);

  const onPointerDown = (e: ReactPointerEvent<SVGRectElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const left = e.currentTarget.getBoundingClientRect().left;
    const px = e.clientX - left;
    const w = useTimeStore.getState().window;
    const full = w !== null && w.t0_ns <= scale.t0 && w.t1_ns >= scale.t1;
    const kind = w ? kindAt(px, scale.x(w.t0_ns), scale.x(w.t1_ns), full) : "new";
    drag.current = { kind, startX: px, left, window: w, moved: false };

    const onMove = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const x = ev.clientX - d.left;
      if (!d.moved && Math.abs(x - d.startX) < CLICK_PX) return;
      d.moved = true;
      setDraft(dragged(d, x, scale));
    };
    const onUp = (ev: PointerEvent) => {
      const d = drag.current;
      stop();
      if (!d) return;
      const x = ev.clientX - d.left;
      const time = useTimeStore.getState();
      if (d.moved || Math.abs(x - d.startX) >= CLICK_PX) time.setWindow(dragged(d, x, scale));
      else time.setPlayhead(scale.t(x));
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", cancel);
      drag.current = null;
      detach.current = null;
      setDraft(null);
    };
    const cancel = () => stop();
    detach.current?.();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", cancel);
    detach.current = stop;
  };

  const shown = draft ?? current;
  const x0 = shown ? scale.x(shown.t0_ns) : 0;
  const x1 = shown ? scale.x(shown.t1_ns) : 0;
  return (
    <g className="rde-timeline-brush">
      {shown && (
        <rect
          data-testid="timeline-window"
          className="rde-timeline-window"
          x={x0}
          y={0}
          width={Math.max(1, x1 - x0)}
          height={p.height}
        />
      )}
      <rect
        data-testid="timeline-brush"
        className="rde-timeline-brush-hit"
        x={0}
        y={0}
        width={Math.max(0, scale.width)}
        height={p.height}
        aria-label={t("timeline.window")}
        onPointerDown={onPointerDown}
        onDoubleClick={(e) => {
          // the timeline around the brush resets on a double click too: once per double click
          e.stopPropagation();
          useTimeStore.getState().resetWindow();
        }}
      />
    </g>
  );
}
