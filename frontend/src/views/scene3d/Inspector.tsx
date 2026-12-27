// The inspector section of a 3D view: which map is drawn, how it is coloured and what is drawn
// over it. The settings are the style keys of the view (docs/ui/README.md "3D scene settings").
import { useTranslation } from "react-i18next";
import { InspectorSection } from "../../app/ui/InspectorSection";
import { Select } from "../../app/ui/Select";
import { Switch } from "../../app/ui/Switch";
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { SCENE3D_SETTINGS } from "../../scene3d/config";
import type { VoxelDetail } from "../../scene3d/voxels/lod";
import type { ColorMode } from "../../scene3d/voxels/messages";
import { readVoxelStyle } from "../../scene3d/voxels/useVoxelState";
import { NumberField } from "../common/formFields";
import type { InspectorProps } from "../types";
import { ColoringFields } from "./ColoringFields";

const SHOWN = [
  ["showRobot", i18nKey.t("scene3d.inspector.robot")],
  ["showPath", i18nKey.t("scene3d.inspector.path")],
  ["showMarkers", i18nKey.t("scene3d.inspector.markers")],
] as const;

export function Scene3dInspector({ spec, onChange }: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const style = (spec.style ?? {}) as Record<string, unknown>;
  const { colorMode, isFinal, cropEdgeM, detail, compareFinal } = readVoxelStyle(spec.style);
  const size = Math.round(SCENE3D_SETTINGS.downsampledVoxelM * 100);
  const set = (patch: Record<string, unknown>) =>
    onChange({ ...spec, style: { ...style, ...patch } as ViewSpec["style"] });
  return (
    <InspectorSection
      id="scene3d.style"
      title={i18nKey.t("scene3d.inspector.section")}
      help="inspector.style"
    >
      <div className="rde-form">
        <label className="rde-form-row">
          <span>{t("scene3d.inspector.mapTime")}</span>
          <Select
            label={t("scene3d.inspector.mapTime")}
            value={isFinal ? "final" : "playhead"}
            options={[
              { value: "playhead", label: t("scene3d.inspector.mapTimePlayhead") },
              { value: "final", label: t("scene3d.inspector.mapTimeFinal") },
            ]}
            onChange={(mapTime) => set({ mapTime })}
          />
        </label>
        <Switch
          checked={compareFinal}
          // the final map has nothing to be compared with
          disabled={isFinal}
          label={t("scene3d.inspector.compare")}
          onChange={(on) => set({ compareFinal: on })}
        />
        <label className="rde-form-row">
          <span>{t("scene3d.inspector.color")}</span>
          <Select<ColorMode>
            label={t("scene3d.inspector.color")}
            value={colorMode}
            options={[
              { value: "height", label: t("scene3d.inspector.colorHeight") },
              { value: "distance", label: t("scene3d.inspector.colorDistance") },
              { value: "time", label: t("scene3d.inspector.colorTime") },
            ]}
            onChange={(next) => set({ colorMode: next })}
          />
        </label>
        <ColoringFields style={spec.style} set={set} />
        <label className="rde-form-row">
          <span>{t("scene3d.inspector.detail")}</span>
          <Select<VoxelDetail>
            label={t("scene3d.inspector.detail")}
            value={detail}
            options={[
              { value: "downsampled", label: t("scene3d.inspector.detailDownsampled", { size }) },
              { value: "near", label: t("scene3d.inspector.detailNear") },
              { value: "full", label: t("scene3d.inspector.detailFull") },
            ]}
            onChange={(voxelDetail) => set({ voxelDetail })}
          />
        </label>
        {SHOWN.map(([key, label]) => (
          <Switch
            key={key}
            checked={style[key] !== false}
            label={t(label)}
            onChange={(on) => set({ [key]: on })}
          />
        ))}
        {detail !== "downsampled" && (
          <>
            <label className="rde-form-row">
              <span>{t("scene3d.inspector.cropEdge")}</span>
              <NumberField
                label={t("scene3d.inspector.cropEdge")}
                value={cropEdgeM}
                valid={(n) => n >= 0}
                onChange={(next) => set({ cropEdgeM: next })}
              />
            </label>
            <p className="rde-form-hint">{t("scene3d.inspector.cropHint")}</p>
          </>
        )}
      </div>
    </InspectorSection>
  );
}
