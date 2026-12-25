// The 3D scene view type (kind "scene3d"): the voxel map with the robot, its path and the markers.
// Its mark is in mark3d.ts.
import { createElement } from "react";
import { i18nKey } from "../../i18n/keys";
import { isTime } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { SceneHost } from "../../scene3d/host/SceneHost";
import { imageExporters } from "../exporters";
import { isNumeric } from "../map2d/defaults";
import type { ShelfDef, ViewType } from "../types";
import { Scene3dInspector } from "./Inspector";
import { mark3d, scene3dDefaults } from "./mark3d";

/** The voxel stream entry of a 3D view (align.base); without one it shows no voxel layers. */
export function voxelEntry(spec: ViewSpec): string | null {
  return spec.align?.base ?? null;
}

const shelves: ShelfDef[] = [
  {
    id: "color",
    multiple: false,
    aggregate: false,
    bin: false,
    accepts: (field, ctx) =>
      isTime(field) || isNumeric(field, ctx) ? true : i18nKey.t("scene3d.refuse.color"),
  },
];

export const scene3dType: ViewType<ViewSpec> = {
  kind: "scene3d",
  label: i18nKey.t("scene3d.label"),
  icon: "cube",
  help: "view.scene3d",
  defaults: scene3dDefaults,
  accepts: mark3d.accepts,
  marks: [],
  shelves,
  Inspector: Scene3dInspector,
  Renderer: ({ spec, ctx, width, height }) =>
    createElement(SceneHost, { spec, ctx, width, height }),
  exporters: imageExporters<ViewSpec>().filter((e) => e.id === "png"),
  // the data comes from the scene and voxel endpoints: /query answers 400 for this kind
  asked: () => null,
};
