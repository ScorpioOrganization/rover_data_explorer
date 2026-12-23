// The first voxel a ray hits (Amanatides and Woo), over the voxels of several grids.
import type { Vec3 } from "../protocol";
import type { VoxelGrid } from "./VoxelGrid";

export interface Hit {
  voxel: [number, number, number];
  /** Meters from the origin to where the ray enters the voxel. */
  distance: number;
  /** Voxel edge in meters. */
  resolution: number;
  /** The index of the grid. */
  layer: number;
}

const AXES = [0, 1, 2] as const;

/** `dir` is a unit vector. */
function march(grid: VoxelGrid, origin: Vec3, dir: Vec3, maxDist: number) {
  const size = grid.voxelSize;
  // the part of the ray inside the box of the grid
  let [enter, exit] = [0, maxDist];
  for (const a of AXES) {
    const [low, high] = [grid.min[a] * size, grid.max[a] * size];
    if (dir[a] === 0) {
      if (!(origin[a] >= low && origin[a] < high)) return null;
      continue;
    }
    const [from, to] = [(low - origin[a]) / dir[a], (high - origin[a]) / dir[a]];
    enter = Math.max(enter, Math.min(from, to));
    exit = Math.min(exit, Math.max(from, to));
  }
  if (!(enter <= exit)) return null;
  const voxel = AXES.map((a) => {
    const at = Math.floor((origin[a] + dir[a] * enter) / size);
    // on the far face of the box the ray is in the last voxel
    return Math.min(grid.max[a] - 1, Math.max(grid.min[a], at));
  }) as [number, number, number];
  const next = AXES.map((a) =>
    dir[a] === 0 ? Infinity : ((voxel[a] + (dir[a] > 0 ? 1 : 0)) * size - origin[a]) / dir[a],
  ) as Vec3;
  for (let distance = enter; ;) {
    if (grid.has(...voxel)) return { voxel, distance };
    const a = next[0] <= next[1] && next[0] <= next[2] ? 0 : next[1] <= next[2] ? 1 : 2;
    distance = next[a];
    if (distance > exit) return null;
    voxel[a] += Math.sign(dir[a]);
    if (voxel[a] < grid.min[a] || voxel[a] >= grid.max[a]) return null;
    next[a] += size / Math.abs(dir[a]);
  }
}

/**
 * The nearest occupied voxel within `maxDist` meters. A grid that is finer wins over a coarser one
 * whose hit is at most one coarse voxel in front: both show the same surface.
 */
export function pickVoxel(
  grids: VoxelGrid[],
  origin: Vec3,
  dir: Vec3,
  maxDist: number,
): Hit | null {
  const length = Math.hypot(...dir);
  const unit = dir.map((c) => c / length) as Vec3;
  const hits = grids.flatMap((grid, layer) => {
    const hit = march(grid, origin, unit, maxDist);
    return hit ? [{ ...hit, resolution: grid.voxelSize, layer }] : [];
  });
  hits.sort((a, b) => a.distance - b.distance);
  const [nearest] = hits;
  if (!nearest) return null;
  return hits.reduce((best, hit) => {
    const tied = hit.distance - nearest.distance <= Math.max(hit.resolution, nearest.resolution);
    return tied && hit.resolution < best.resolution ? hit : best;
  }, nearest);
}
