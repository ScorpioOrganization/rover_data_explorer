// The voxel map of a 3D view: what the page asks the render worker for, and a note when there is
// no map to see.
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../app/ui/errorText";
import { Icon } from "../../app/ui/icons";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { useVoxelState, type VoxelScene } from "./useVoxelState";

export function VoxelLayers(p: { spec: ViewSpec; ctx: SchemaContext; scene: VoxelScene }) {
  const { t } = useTranslation();
  const { clearError } = p.scene;
  const { status, error } = useVoxelState(p.spec, p.ctx, p.scene);

  const isWhole = status?.state === "shown" && !status.isPartial;
  useEffect(() => {
    if (isWhole) clearError("layer_too_large");
  }, [isWhole, clearError]);

  let note: string | null = null;
  if (error) {
    note = error.code === "unsupported" ? t("scene3d.voxels.unsupported") : errorText(error);
  } else if (status?.state === "loading") {
    note = t("scene3d.voxels.loading");
  } else if (status?.state === "invalid") {
    note = status.reason === "no_data" ? t("scene3d.voxels.no_data") : t("scene3d.voxels.invalid");
  } else if (status?.state === "failed") {
    note = status.code === "too_large" ? t("scene3d.voxels.too_large") : errorText(status);
  }
  const state = error ? "failed" : (status?.state ?? "none");
  return (
    <div
      data-testid="scene3d-voxels"
      data-state={state}
      data-time-ns={status?.state === "shown" ? (status.tNs ?? "final") : undefined}
      data-lod={status?.state === "shown" ? status.lod : undefined}
      data-detail={status?.state === "shown" ? status.crop !== null : undefined}
    >
      {note !== null && (
        <div className="rde-empty-banner" role="status">
          {state !== "loading" && <Icon name="warning" />}
          <span>{note}</span>
        </div>
      )}
    </div>
  );
}
