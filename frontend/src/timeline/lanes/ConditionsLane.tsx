// Conditions lane: the time the conditions leave out (shaded), highlighted time (accent) and a
// thin row per enabled condition with its matched intervals.
import { useSessionStore } from "../../app/stores/sessionStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { useConditionIntervals } from "../../data/useConditionIntervals";
import type { Interval } from "../../model/generated/Interval";
import type { LaneProps } from "../lanes";

/** Height of the summary row (left out and highlighted time) in px. */
export const CONDITION_SUMMARY_PX = 8;
/** Height of the row of one condition in px (with a 1 px gap). */
export const CONDITION_ROW_PX = 5;

/** The parts of [t0, t1] outside the sorted, disjoint `keep` intervals. */
export function complement(keep: Interval[], t0: number, t1: number): Interval[] {
  const out: Interval[] = [];
  let from = t0;
  for (const k of [...keep].sort((a, b) => a.t0_ns - b.t0_ns)) {
    if (k.t0_ns > from) out.push({ t0_ns: from, t1_ns: Math.min(k.t0_ns, t1) });
    from = Math.max(from, k.t1_ns);
    if (from >= t1) break;
  }
  if (from < t1) out.push({ t0_ns: from, t1_ns: t1 });
  return out.filter((i) => i.t1_ns > i.t0_ns);
}

/** Enabled workspace conditions now (for the lane's visible() and height). */
export function enabledConditionCount(): number {
  return useWorkspaceStore.getState().conditions.filter((c) => c.enabled).length;
}

export function ConditionsLane(p: LaneProps) {
  const ctx = useSessionStore((s) => s.ctx);
  const conditions = useWorkspaceStore((s) => s.conditions);
  const { byId, keep, highlight } = useConditionIntervals();
  if (!ctx) return null;
  const span = (i: Interval) => {
    const x0 = p.scale.x(i.t0_ns);
    return { x: x0, width: Math.max(1, p.scale.x(i.t1_ns) - x0) };
  };
  const enabled = conditions.filter((c) => c.enabled);
  return (
    <g className="rde-timeline-conditions">
      {keep &&
        complement(keep, ctx.startNs, ctx.endNs).map((i) => (
          <rect
            key={`d${i.t0_ns}`}
            data-testid="condition-dropped"
            className="rde-timeline-dropped"
            y={0}
            height={CONDITION_SUMMARY_PX}
            {...span(i)}
          />
        ))}
      {highlight?.map((i) => (
        <rect
          key={`h${i.t0_ns}`}
          data-testid="condition-highlight"
          className="rde-timeline-highlight"
          y={0}
          height={CONDITION_SUMMARY_PX}
          {...span(i)}
        />
      ))}
      {enabled.map((c, row) => (
        <g
          key={c.id}
          data-testid={`condition-row-${c.id}`}
          data-mode={c.mode}
          className="rde-timeline-condition-row"
          transform={`translate(0, ${CONDITION_SUMMARY_PX + row * CONDITION_ROW_PX + 1})`}
        >
          {(byId[c.id] ?? []).map((i) => (
            <rect key={i.t0_ns} y={0} height={CONDITION_ROW_PX - 1} {...span(i)} />
          ))}
        </g>
      ))}
    </g>
  );
}
