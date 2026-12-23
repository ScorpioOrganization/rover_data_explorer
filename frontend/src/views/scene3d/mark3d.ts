// The 3D mark: it fits every session with a voxel stream, whatever is on the shelves.
import { SCENE3D_SETTINGS } from "../../scene3d/config";
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { emptyViewSpec } from "../../model/viewSpec";
import type { MarkDef } from "../types";

/** The voxel stream entries of the session, by name. */
export function voxelEntries(ctx: SchemaContext): string[] {
  return ctx.schema.topics
    .filter((t) =>
      [t, ...t.children].some((table) => table.fields.some((f) => f.role === "voxel_stream")),
    )
    .map((t) => t.entry)
    .sort();
}

/** A new 3D view of the session, on its first voxel entry when it has one. */
export function scene3dDefaults(ctx: SchemaContext): ViewSpec {
  const [base] = voxelEntries(ctx);
  return {
    ...emptyViewSpec("scene3d"),
    align: base === undefined ? null : { base, method: "nearest", tolerance_s: null },
    style: {
      colorMode: "height",
      mapTime: "playhead",
      showRobot: true,
      showPath: true,
      showMarkers: true,
      cropEdgeM: SCENE3D_SETTINGS.cropEdgeM,
    },
  };
}

export const mark3d: MarkDef = {
  id: "3d",
  label: i18nKey.t("scene3d.mark"),
  icon: "cube",
  accepts: (_enc, ctx) => voxelEntries(ctx).length > 0,
  apply: (from, ctx) => ({ ...scene3dDefaults(ctx), id: from.id, title: from.title }),
};
