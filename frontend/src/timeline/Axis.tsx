// The time axis row of the timeline: tick lines and labels over the whole session.
import type { TimeMode } from "../model/time";
import { niceTicks, type TimeScale } from "./scale";

/** Labels start this far (px) right of their tick. */
const LABEL_DX = 3;

/**
 * Ticks of `scale` with clock labels (UTC or local, by `utc`) or "T+hh:mm:ss" since `startNs`
 * (mode "since_start", the recorded start ctx.startNs); tick lines run `height` px down, over the
 * lanes too.
 */
export function Axis(p: {
  scale: TimeScale;
  axisHeight: number;
  height: number;
  mode: TimeMode;
  utc: boolean;
  startNs: number;
}) {
  const ticks = niceTicks(p.scale, p.mode, p.utc, p.startNs);
  return (
    <g data-testid="timeline-axis" className="rde-timeline-axis">
      <line
        className="rde-timeline-axis-base"
        x1={0}
        x2={p.scale.width}
        y1={p.axisHeight}
        y2={p.axisHeight}
      />
      {ticks.map((tick) => {
        const x = p.scale.x(tick.ns);
        return (
          <g key={tick.ns}>
            <line className="rde-timeline-tick" x1={x} x2={x} y1={p.axisHeight / 2} y2={p.height} />
            <text className="rde-timeline-tick-label" x={x + LABEL_DX} y={p.axisHeight / 2}>
              {tick.label}
            </text>
          </g>
        );
      })}
    </g>
  );
}
