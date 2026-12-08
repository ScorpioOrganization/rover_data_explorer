// The playhead of the timeline: a line over every lane and a handle on the axis row to drag it.
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../app/stores/timeStore";
import type { TimeScale } from "./scale";

/** Half width of the handle in px. */
const HANDLE_PX = 5;

/** The playhead at `useTimeStore.playheadNs` (nothing without one); dragging the handle moves it. */
export function Playhead(p: { scale: TimeScale; axisHeight: number; height: number }) {
  const { t } = useTranslation();
  const playheadNs = useTimeStore((s) => s.playheadNs);
  const detach = useRef<(() => void) | null>(null);
  const { scale } = p;

  useEffect(() => () => detach.current?.(), []);

  if (playheadNs === null) return null;
  const x = scale.x(playheadNs);

  const onPointerDown = (e: ReactPointerEvent<SVGElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const svg = e.currentTarget.ownerSVGElement ?? e.currentTarget;
    const left = svg.getBoundingClientRect().left;
    const onMove = (ev: PointerEvent) =>
      useTimeStore.getState().setPlayhead(scale.t(ev.clientX - left));
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      detach.current = null;
    };
    detach.current?.();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    detach.current = stop;
  };

  const top = p.axisHeight;
  return (
    <g className="rde-timeline-playhead" data-testid="timeline-playhead">
      <line className="rde-timeline-playhead-line" x1={x} x2={x} y1={0} y2={p.height} />
      <path
        className="rde-timeline-playhead-handle"
        d={`M ${x - HANDLE_PX} 0 H ${x + HANDLE_PX} V ${top - HANDLE_PX} L ${x} ${top} L ${x - HANDLE_PX} ${top - HANDLE_PX} Z`}
        aria-label={t("timeline.playheadHandle")}
        onPointerDown={onPointerDown}
      />
    </g>
  );
}
