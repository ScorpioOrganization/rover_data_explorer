// The path and the markers of a 3D view: what the render worker is asked to draw, and a note when
// they cannot be fetched.
import { useTranslation } from "react-i18next";
import { errorText } from "../../app/ui/errorText";
import { Icon } from "../../app/ui/icons";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { useOverlayData, type OverlayScene } from "./useOverlayData";

export function Overlays(p: { spec: ViewSpec; ctx: SchemaContext; scene: OverlayScene }) {
  const { t } = useTranslation();
  const status = useOverlayData(p.spec, p.ctx, p.scene);
  return (
    <div
      data-testid="scene3d-overlays"
      data-loading={status?.loading}
      data-path={status?.path}
      data-paths={status?.paths}
      data-goals={status?.goals}
      data-time-ns={status?.tNs ?? undefined}
    >
      {!!status?.failed && (
        <div className="rde-empty-banner" role="status">
          <Icon name="warning" />
          <span>{t("scene3d.overlay.failed", { reason: errorText({ code: status.failed }) })}</span>
        </div>
      )}
    </div>
  );
}
