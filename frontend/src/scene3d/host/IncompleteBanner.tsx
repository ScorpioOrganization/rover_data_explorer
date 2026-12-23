// The banner of a 3D view where the session has no voxel map: why, and the way to the nearest time
// with one. The stretches without a map are those of the voxel lane of the timeline; a 409 of the
// render worker says it when they do not (yet).
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../../app/stores/timeStore";
import { Button } from "../../app/ui/Button";
import { Icon } from "../../app/ui/icons";
import { useTimelineEvents } from "../../timeline/events";
import type { VoxelStatus } from "../voxels/messages";
import { gapAt, nearestValidTime, REASON_KEYS, type ValiditySpan } from "../voxels/validity";

export interface Incomplete {
  /** Null when no time of the session has a map. */
  reason: string | null;
  /** The nearest time with a map; null when the view does not follow the playhead or has none. */
  jumpNs: number | null;
}

/**
 * Whether the view has no map to show, and why. isFinal: the view shows the final map whatever the
 * playhead is. status: what the voxel module of the render worker said last.
 */
export function useIncomplete(
  entry: string | null,
  isFinal: boolean,
  status: VoxelStatus | null,
): Incomplete | null {
  const { data } = useTimelineEvents();
  const playheadNs = useTimeStore((s) => s.playheadNs);
  const events = data?.lanes.get(`voxel_validity:${entry}`) ?? [];
  const spans: ValiditySpan[] = events.map((e) => ({
    t0_ns: e.t0,
    t1_ns: e.t1,
    valid: e.label === "valid",
    reason: e.label === "valid" ? null : e.label,
  }));
  if (spans.length > 0 && !spans.some((s) => s.valid)) return { reason: null, jumpNs: null };

  const t = isFinal ? null : playheadNs;
  let reason = t === null ? undefined : gapAt(spans, t)?.reason;
  // a 409 of another stretch is out of date: the map of this time is on its way
  if (reason === undefined && status?.state === "invalid") {
    const isHere = t === null || (t >= status.t0Ns && t < (status.t1Ns ?? Infinity));
    if (isHere) reason = status.reason;
  }
  if (reason === undefined) return null;
  return { reason, jumpNs: t === null ? null : nearestValidTime(spans, t) };
}

export function IncompleteBanner({ reason, jumpNs }: Incomplete) {
  const { t } = useTranslation();
  const key = reason === null ? undefined : REASON_KEYS[reason];
  const why = reason === null ? t("scene3d.incomplete.noHistory") : key ? t(key) : reason;
  return (
    <div
      className="rde-empty-banner rde-scene3d-incomplete"
      data-testid="scene3d-incomplete"
      role="status"
    >
      <Icon name="warning" />
      <span>
        <strong>{t("scene3d.incomplete.title")}</strong>: {why}
      </span>
      {jumpNs !== null && (
        <Button onClick={() => useTimeStore.getState().setPlayhead(jumpNs)}>
          {t("scene3d.incomplete.jump")}
        </Button>
      )}
    </div>
  );
}
