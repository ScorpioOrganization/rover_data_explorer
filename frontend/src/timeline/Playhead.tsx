// The playhead of the timeline: a line over every lane and a handle on the axis row to drag it.
// It lies over the timeline SVG as an element of its own, moved by a transform, so that a move
// does not repaint the lanes.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../app/stores/timeStore";
import type { TimeScale } from "./scale";
import { holdPlayback, PLAYBACK_UPDATE_MS } from "./usePlayback";

/** Half width of the handle in px. */
const HANDLE_PX = 5;

/**
 * Drags the playhead: `show` gets every pointer position, the time store one at most every
 * PLAYBACK_UPDATE_MS and the last one on release; `done` is called after a release. Playback
 * waits during the drag. Returns a function that ends the drag without writing.
 */
function startDrag(
  timeAt: (clientX: number) => number,
  show: (ns: number) => void,
  done: () => void,
): () => void {
  let waiting: number | null = null;
  let timer: number | null = null;

  const write = (ns: number) => {
    waiting = null;
    useTimeStore.getState().setPlayhead(ns);
    timer = window.setTimeout(() => {
      timer = null;
      if (waiting !== null) write(waiting);
    }, PLAYBACK_UPDATE_MS);
  };
  const move = (e: PointerEvent) => {
    const ns = timeAt(e.clientX);
    show(ns);
    if (timer === null) write(ns);
    else waiting = ns;
  };
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", release);
    window.removeEventListener("pointercancel", release);
    if (timer !== null) window.clearTimeout(timer);
    holdPlayback(false);
  };
  const release = () => {
    if (waiting !== null) useTimeStore.getState().setPlayhead(waiting);
    stop();
    done();
  };

  holdPlayback(true);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);
  return stop;
}

/** The playhead at `useTimeStore.playheadNs` (nothing without one); dragging the handle moves it. */
export function Playhead(p: { scale: TimeScale; axisHeight: number; height: number }) {
  const { t } = useTranslation();
  const playheadNs = useTimeStore((s) => s.playheadNs);
  // where the pointer is during a drag: the store follows it at a lower rate
  const [dragNs, setDragNs] = useState<number | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const detach = useRef<(() => void) | null>(null);
  const { scale } = p;

  useEffect(() => () => detach.current?.(), []);

  const ns = dragNs ?? playheadNs;
  if (ns === null) return null;

  const onPointerDown = (e: ReactPointerEvent<SVGElement>) => {
    if (e.button !== 0 || !layer.current) return;
    e.preventDefault();
    const left = layer.current.getBoundingClientRect().left;
    detach.current?.();
    detach.current = startDrag(
      (clientX) => Math.min(scale.t1, Math.max(scale.t0, scale.t(clientX - left))),
      setDragNs,
      () => setDragNs(null),
    );
  };

  const top = p.axisHeight;
  const w = HANDLE_PX;
  return (
    <div
      ref={layer}
      className="rde-timeline-playhead-layer"
      style={{ width: scale.width, height: p.height }}
    >
      <div
        className="rde-timeline-playhead"
        data-testid="timeline-playhead"
        style={{
          transform: `translateX(${scale.x(ns)}px)`,
          // half the width of the handle: the line is at the translation
          left: -HANDLE_PX,
        }}
      >
        <svg width={2 * w} height={p.height}>
          <line className="rde-timeline-playhead-line" x1={w} x2={w} y1={0} y2={p.height} />
          <path
            className="rde-timeline-playhead-handle"
            d={`M 0 0 H ${2 * w} V ${top - w} L ${w} ${top} L 0 ${top - w} Z`}
            aria-label={t("timeline.playheadHandle")}
            onPointerDown={onPointerDown}
          />
        </svg>
      </div>
    </div>
  );
}
