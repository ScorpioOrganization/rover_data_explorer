// The robot of a 3D view: what the render worker is asked to draw, and a note when it cannot be
// fetched.
import { useTranslation } from "react-i18next";
import { errorText } from "../../app/ui/errorText";
import { Icon } from "../../app/ui/icons";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { useRobotState, type RobotScene } from "./useRobotState";

export function RobotModel(p: { spec: ViewSpec; ctx: SchemaContext; scene: RobotScene }) {
  const { t } = useTranslation();
  const status = useRobotState(p.spec, p.ctx, p.scene);
  let note: string | null = null;
  if (status?.state === "failed") {
    // the model itself: its cause is in the note of the scene and in the console
    note =
      status.code === "robot_model"
        ? t("scene3d.robot.model")
        : t("scene3d.robot.failed", { reason: errorText(status) });
  }
  return (
    <div
      data-testid="scene3d-robot"
      data-state={status?.state ?? "none"}
      data-time-ns={status?.state === "shown" ? status.tNs : undefined}
      data-position={status?.state === "shown" ? status.position.join(",") : undefined}
    >
      {note !== null && (
        <div className="rde-empty-banner" role="status">
          <Icon name="warning" />
          <span>{note}</span>
        </div>
      )}
    </div>
  );
}
