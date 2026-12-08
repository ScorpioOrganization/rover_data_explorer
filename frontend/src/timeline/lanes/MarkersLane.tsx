// Error and warning lane: a tick per counter event, red for errors, amber for warnings.
import { useTranslation } from "react-i18next";
import { useTimelineEvents } from "../events";
import { markerKind, type LaneProps } from "../lanes";

/** Prefix of the counter lanes of GET timeline-events. */
const COUNTER_PREFIX = "counter:";

export function MarkersLane(p: LaneProps) {
  const { t } = useTranslation();
  const { data } = useTimelineEvents();
  const markers: { lane: string; t0: number; label: string }[] = [];
  for (const [lane, events] of data?.lanes ?? []) {
    if (!lane.startsWith(COUNTER_PREFIX)) continue;
    for (const e of events) markers.push({ lane, t0: e.t0, label: e.label });
  }
  return (
    <g className="rde-timeline-markers">
      {markers.map((m, i) => {
        const x = p.scale.x(m.t0);
        return (
          <line
            key={i}
            data-testid={`marker-${i}`}
            data-kind={markerKind(m.lane)}
            className="rde-timeline-marker"
            x1={x}
            x2={x}
            y1={1}
            y2={p.height - 1}
          >
            <title>
              {t("timeline.markerTitle", {
                field: m.lane.slice(COUNTER_PREFIX.length),
                label: m.label,
              })}
            </title>
          </line>
        );
      })}
    </g>
  );
}
