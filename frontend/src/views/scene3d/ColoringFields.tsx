// The inspector fields of how the map is coloured: level 0 of the height colours and how fast the
// colours change (scene3d/voxels/coloring.ts).
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Select } from "../../app/ui/Select";
import { SCENE3D_SETTINGS } from "../../scene3d/config";
import { linkNames, URDF_URL } from "../../scene3d/robot/urdf";
import {
  isOffset,
  isSpeed,
  readColoringStyle,
  type ColoringStyle,
} from "../../scene3d/voxels/coloring";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { NumberField } from "../common/formFields";

/** The links of the robot model, once `isAsked`; none while it loads and when it cannot be read. */
function useLinkNames(isAsked: boolean): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!isAsked) return;
    const left = new AbortController();
    fetch(URDF_URL, { signal: left.signal })
      .then(async (response) => (response.ok ? linkNames(await response.text()) : []))
      .then(setNames)
      // the list then has the chosen link only
      .catch(() => {});
    return () => left.abort();
  }, [isAsked]);
  return names;
}

export function ColoringFields(p: {
  style: ViewSpec["style"];
  set(patch: Partial<ColoringStyle>): void;
}) {
  const { t } = useTranslation();
  const { levelMode, levelLink, levelOffsetM, colorSpeed } = readColoringStyle(p.style);
  const names = useLinkNames(levelMode === "rover");
  const links = [...new Set([SCENE3D_SETTINGS.levelLink, ...names, levelLink])];
  return (
    <>
      <label className="rde-form-row">
        <span>{t("scene3d.inspector.level")}</span>
        <Select<ColoringStyle["levelMode"]>
          label={t("scene3d.inspector.level")}
          value={levelMode}
          options={[
            { value: "map", label: t("scene3d.inspector.levelMap") },
            { value: "rover", label: t("scene3d.inspector.levelRover") },
          ]}
          onChange={(next) => p.set({ levelMode: next })}
        />
      </label>
      {levelMode === "rover" && (
        <label className="rde-form-row">
          <span>{t("scene3d.inspector.levelLink")}</span>
          <Select
            label={t("scene3d.inspector.levelLink")}
            value={levelLink}
            options={links.map((name) => ({ value: name, label: name }))}
            onChange={(next) => p.set({ levelLink: next })}
          />
        </label>
      )}
      <label className="rde-form-row">
        <span>{t("scene3d.inspector.levelOffset")}</span>
        <NumberField
          label={t("scene3d.inspector.levelOffset")}
          value={levelOffsetM}
          valid={isOffset}
          onChange={(next) => p.set({ levelOffsetM: next })}
        />
      </label>
      <label className="rde-form-row">
        <span>{t("scene3d.inspector.colorSpeed")}</span>
        <NumberField
          label={t("scene3d.inspector.colorSpeed")}
          value={colorSpeed}
          valid={isSpeed}
          onChange={(next) => p.set({ colorSpeed: next })}
        />
      </label>
    </>
  );
}
