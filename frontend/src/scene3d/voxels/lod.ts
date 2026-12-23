// Which levels of detail of the voxel map the 3D scene draws. Boxes are in the renderer's Y-up
// world, meters.
import type { Vec3 } from "../protocol";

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
 * The finest level whose map fits the coarse budget for the whole area (else the coarsest one),
 * and full detail in the crop box when that level is coarser than the recorded one. A detail
 * budget of 0 turns the crop box off.
 */
export function planLod(input: {
  /** Voxel edge per level, finest first. */
  levels: number[];
  voxelsPerLevel: number[];
  crop: CropBox | null;
  budgets: { coarse: number; detail: number };
}): LodPlan {
  const { levels, voxelsPerLevel, crop, budgets } = input;
  const fits = levels.findIndex((_, i) => (voxelsPerLevel[i] ?? Infinity) <= budgets.coarse);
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
