// Autonomy state lane: the bands of the autonomy manager state, coloured by value.
import { AUTONOMY_STATE_LANE, type LaneProps } from "../lanes";
import { useTimelineEvents } from "../events";

/** A band shows its label when it is at least this wide per character, plus LABEL_PAD_PX. */
const CHAR_PX = 7;
const LABEL_PAD_PX = 8;

/** The categorical colour of a state value: --rde-c1 to --rde-c8 (value modulo 8; none: c8). */
export function stateColor(value: number | null): string {
  const i = value === null ? 7 : ((Math.trunc(value) % 8) + 8) % 8;
  return `var(--rde-c${i + 1})`;
}

export function AutonomyLane(p: LaneProps) {
  const { data } = useTimelineEvents();
  const bands = data?.lanes.get(AUTONOMY_STATE_LANE) ?? [];
  return (
    <g className="rde-timeline-states">
      {bands.map((b, i) => {
        const x0 = p.scale.x(b.t0);
        const w = Math.max(1, p.scale.x(b.t1) - x0);
        const showLabel = w >= b.label.length * CHAR_PX + LABEL_PAD_PX;
        return (
          <g key={i}>
            <rect
              data-testid={`state-band-${i}`}
              data-value={b.value ?? undefined}
              x={x0}
              y={1}
              width={w}
              height={p.height - 2}
              style={{ fill: stateColor(b.value) }}
            >
              <title>{b.label}</title>
            </rect>
            {showLabel && (
              <text className="rde-timeline-state-label" x={x0 + 4} y={p.height / 2}>
                {b.label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}
