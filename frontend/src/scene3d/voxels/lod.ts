// Which levels of detail of the voxel map the 3D scene draws. Boxes are in the renderer's Y-up
// world, meters.
import { SCENE3D_SETTINGS } from "../config";
import type { Vec3 } from "../protocol";

/**
 * How much of the map is drawn downsampled: all of it, all but a box around the robot, or only what
 * the budget asks for.
 */
export type VoxelDetail = "downsampled" | "near" | "full";

/** The smallest voxel edge of the map of the whole area, in meters. */
export const minEdgeOf = (detail: VoxelDetail) =>
  detail === "full" ? 0 : SCENE3D_SETTINGS.downsampledVoxelM;

export interface CropBox {
  min: Vec3;
  max: Vec3;
}

export interface LodPlan {
  /** The whole area; "outside" leaves out the crop box, which the detail layer draws. */
  coarse: { lod: number; crop: CropBox | null; mode: "all" | "outside" };
  /** The crop box at the recorded resolution. */
  detail: { lod: 0; crop: CropBox } | null;
}

/**
 * The finest level of at least `minEdge` whose map fits the coarse budget for the whole area (else
 * the coarsest one), and full detail in the crop box when that level is coarser than the recorded one. A detail
 * budget of 0 turns the crop box off.
 */
export function planLod(input: {
  /** Voxel edge per level, finest first. */
  levels: number[];
  voxelsPerLevel: number[];
  crop: CropBox | null;
  budgets: { coarse: number; detail: number };
  minEdge?: number;
}): LodPlan {
  const { levels, voxelsPerLevel, crop, budgets, minEdge = 0 } = input;
  const fits = levels.findIndex(
    // the edges are floats: 4 * 0.02 is the level of 0.08
    (edge, i) => edge >= minEdge * (1 - 1e-6) && (voxelsPerLevel[i] ?? Infinity) <= budgets.coarse,
  );
  const lod = fits < 0 ? Math.max(0, levels.length - 1) : fits;
  const coarser = (levels[lod] ?? 0) > (levels[0] ?? 0);
  if (!crop || !coarser || budgets.detail <= 0) {
    return { coarse: { lod, crop: null, mode: "all" }, detail: null };
  }
  return { coarse: { lod, crop, mode: "outside" }, detail: { lod: 0, crop } };
}

/** The cube with edges of `edgeM` meters around `center`. */
export function cropAround(center: Vec3, edgeM: number): CropBox {
  const half = edgeM / 2;
  return {
    min: center.map((c) => c - half) as Vec3,
    max: center.map((c) => c + half) as Vec3,
  };
}
