// Voxel validity lane: per voxel stream the time with a map as a solid bar, the time without one
// hatched (the tooltip says why), and a tick where the voxel edge changes.
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { REASON_KEYS } from "../../scene3d/voxels/validity";
import { useTimelineEvents, type TimelineEvent } from "../events";
import type { LaneProps } from "../lanes";

/** Height of the row of one voxel stream in px, that of a row name. */
export const VOXEL_ROW_PX = 12;
/** Least width of a block without a map in px: a short gap must not get lost. */
const MIN_GAP_PX = 3;
/** Distance of the hatch lines in px. */
const HATCH_PX = 5;
/** Prefix of the validity lanes of GET timeline-events. */
const VALIDITY_PREFIX = "voxel_validity:";

/** The voxel entries among the lanes of the timeline events. */
export function voxelEntries(lanes: Iterable<string>): string[] {
  return [...lanes]
    .filter((lane) => lane.startsWith(VALIDITY_PREFIX))
    .map((lane) => lane.slice(VALIDITY_PREFIX.length));
}

/** The blocks with their place in time, those with a map first: a gap is drawn over them. */
function validFirst(events: TimelineEvent[]): [TimelineEvent, number][] {
  const numbered = events.map((e, i): [TimelineEvent, number] => [e, i]);
  return numbered.sort(([a], [b]) => Number(b.label === "valid") - Number(a.label === "valid"));
}

export function VoxelValidityLane(p: LaneProps) {
  const { t } = useTranslation();
  const { data } = useTimelineEvents();
  const hatch = useId();
  const lanes = data?.lanes;
  const reasonText = (reason: string) => {
    const key = REASON_KEYS[reason];
    return key ? t(key) : reason;
  };
  return (
    <g className="rde-timeline-voxels">
      <defs>
        <pattern
          id={hatch}
          patternUnits="userSpaceOnUse"
          width={HATCH_PX}
          height={HATCH_PX}
          patternTransform="rotate(45)"
        >
          <line className="rde-timeline-voxel-hatch" x1={0} y1={0} x2={0} y2={HATCH_PX} />
        </pattern>
      </defs>
      {voxelEntries(lanes?.keys() ?? []).map((entry, row) => {
        const resolutions = lanes?.get(`voxel_resolution:${entry}`) ?? [];
        return (
          <g key={entry} transform={`translate(0, ${row * VOXEL_ROW_PX})`}>
            {validFirst(lanes?.get(`${VALIDITY_PREFIX}${entry}`) ?? []).map(([e, i]) => {
              const x = p.scale.x(e.t0);
              const isValid = e.label === "valid";
              return (
                <rect
                  key={e.t0}
                  data-testid={`voxel-span-${i}`}
                  data-valid={isValid}
                  className="rde-timeline-voxel-span"
                  fill={isValid ? undefined : `url(#${hatch})`}
                  x={x}
                  y={1}
                  width={Math.max(isValid ? 1 : MIN_GAP_PX, p.scale.x(e.t1) - x)}
                  height={VOXEL_ROW_PX - 2}
                >
                  <title>
                    {isValid
                      ? t("timeline.voxels.valid")
                      : t("timeline.voxels.invalid", { reason: reasonText(e.label) })}
                  </title>
                </rect>
              );
            })}
            {resolutions.map((e, i) => {
              // the first segment, or a new one with the same edge, changes nothing
              const before = resolutions[i - 1];
              if (!before || before.label === e.label) return null;
              const x = p.scale.x(e.t0);
              return (
                <line
                  key={e.t0}
                  data-testid="voxel-resolution"
                  className="rde-timeline-voxel-resolution"
                  x1={x}
                  x2={x}
                  y1={0}
                  y2={VOXEL_ROW_PX}
                >
                  <title>{t("timeline.voxels.resolution", { edge: e.label })}</title>
                </line>
              );
            })}
          </g>
        );
      })}
    </g>
  );
}
