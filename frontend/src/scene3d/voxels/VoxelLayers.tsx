// The voxel map of a 3D view: what the page asks the render worker for, and a note when there is
// no map to see.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../../app/stores/timeStore";
import { errorText } from "../../app/ui/errorText";
import { Icon } from "../../app/ui/icons";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { formatTime } from "../../model/time";
import { SCENE3D_SETTINGS } from "../config";
import { IncompleteBanner, useIncomplete } from "../host/IncompleteBanner";
import { useColoring } from "./coloring";
import { useVoxelState, type VoxelScene } from "./useVoxelState";

/** Whether `is` has been true for `ms`. */
function useLasting(is: boolean, ms: number): boolean {
  const [isLasting, setIsLasting] = useState(false);
  useEffect(() => {
    if (!is) return;
    const timer = setTimeout(() => setIsLasting(true), ms);
    return () => {
      clearTimeout(timer);
      setIsLasting(false);
    };
  }, [is, ms]);
  return isLasting;
}

export function VoxelLayers(p: { spec: ViewSpec; ctx: SchemaContext; scene: VoxelScene }) {
  const { t } = useTranslation();
  const { clearError } = p.scene;
  useColoring(p.spec, p.scene);
  const { status, error, isFinal, compareProblem } = useVoxelState(p.spec, p.ctx, p.scene);
  const incomplete = useIncomplete(p.spec.align?.base ?? null, isFinal, status);

  const isWhole = status?.state === "shown" && !status.isPartial;
  useEffect(() => {
    if (isWhole) clearError("layer_too_large");
  }, [isWhole, clearError]);

  const isBehind = status?.state === "shown" && !status.isCurrent;
  const isLate = useLasting(isBehind, SCENE3D_SETTINGS.staleNoteDelayMs);
  const mode = useTimeStore((s) => s.timeMode);
  const utc = useTimeStore((s) => s.utc);
  /** Says of what time the map in the picture is. */
  const mapOf = (ns: number | null) =>
    ns === null
      ? t("scene3d.voxels.mapOfEnd")
      : t("scene3d.voxels.mapOf", { time: formatTime(ns, mode, p.ctx.startNs, utc) });

  let note: string | null = null;
  if (error) {
    note = error.code === "unsupported" ? t("scene3d.voxels.unsupported") : errorText(error);
  } else if (incomplete) {
    // the banner says all there is to say
  } else if (status?.state === "loading") {
    note = t("scene3d.voxels.loading");
  } else if (status?.state === "failed") {
    if (status.code === "too_large") note = t("scene3d.voxels.too_large");
    else if (status.code === "no_level") note = t("scene3d.voxels.no_level");
    else note = errorText(status);
    if (status.mapNs !== null) {
      const picture = mapOf(status.mapNs);
      note = t("scene3d.voxels.failedBehind", { reason: note, picture });
    }
  } else if (status?.state === "shown" && isBehind && isLate) {
    note = t("scene3d.voxels.behind", { picture: mapOf(status.tNs) });
  }
  let compareNote: string | null = null;
  if (compareProblem === "too_large") compareNote = t("scene3d.compare.too_large");
  else if (compareProblem === "invalid") compareNote = t("scene3d.compare.invalid");
  else if (compareProblem !== null) {
    compareNote = t("scene3d.compare.failed", { reason: errorText({ code: compareProblem }) });
  }
  const state = error ? "failed" : (status?.state ?? "none");
  return (
    <div
      data-testid="scene3d-voxels"
      data-state={state}
      data-time-ns={status?.state === "shown" ? (status.tNs ?? "final") : undefined}
      data-current={status?.state === "shown" ? status.isCurrent : undefined}
      data-lod={status?.state === "shown" ? status.lod : undefined}
      data-detail={status?.state === "shown" ? status.crop !== null : undefined}
    >
      {note !== null && (
        <div className="rde-empty-banner" role="status">
          {state !== "loading" && state !== "shown" && <Icon name="warning" />}
          <span>{note}</span>
        </div>
      )}
      {compareNote !== null && (
        <div className="rde-empty-banner" role="status">
          <Icon name="warning" />
          <span>{compareNote}</span>
        </div>
      )}
      {!error && incomplete && <IncompleteBanner {...incomplete} />}
    </div>
  );
}
