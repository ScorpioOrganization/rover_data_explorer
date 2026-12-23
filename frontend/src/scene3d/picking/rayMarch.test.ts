import { describe, expect, it } from "vitest";
import { blockBytes, fullBytes, type Block } from "../../test/voxelBytes";
import type { Vec3 } from "../protocol";
import { pickVoxel } from "./rayMarch";
import { VoxelGrid } from "./VoxelGrid";

/** The block and mask of one voxel. */
function voxel(x: number, y: number, z: number): Block {
  const at = (v: number, side: number) => v - (((v % side) + side) % side);
  const [bx, by, bz] = [at(x, 4), at(y, 4), at(z, 2)];
  return [bx, by, bz, (1 << (x - bx + 4 * (y - by) + 16 * (z - bz))) >>> 0];
}

const grid = (size: number, ...voxels: [number, number, number][]) =>
  new VoxelGrid(fullBytes(...voxels.map((v) => voxel(...v))).buffer as ArrayBuffer, size);

const ALONG_X: Vec3 = [1, 0, 0];

describe("VoxelGrid", () => {
  it("has the voxels of the FULL bytes, also negative ones and both halves of a page", () => {
    const set: [number, number, number][] = [
      [0, 0, 0],
      [-1, -70, 3],
      [63, 64, 2],
      [5, 9, 13],
    ];
    const g = grid(0.1, ...set);
    for (const v of set) expect(g.has(...v)).toBe(true);
    expect(g.has(1, 0, 0)).toBe(false);
    expect(g.has(5, 9, 15)).toBe(false);
    expect(g.has(1000, 0, 0)).toBe(false);
  });

  it("reads the bytes it was given without copying them", () => {
    const bytes = fullBytes(voxel(0, 0, 0));
    const g = new VoxelGrid(bytes.buffer as ArrayBuffer, 0.1);
    new DataView(bytes.buffer).setUint32(16, 0, true);
    expect(g.has(0, 0, 0)).toBe(false);
  });

  it("takes delta blocks, which replace masks and can add groups", () => {
    const g = grid(0.1, [0, 0, 0]);
    g.apply(blockBytes([0, 0, 0, 0], voxel(-100, 2, 6)));
    expect(g.has(0, 0, 0)).toBe(false);
    expect(g.has(-100, 2, 6)).toBe(true);
  });
});

describe("pickVoxel", () => {
  it("hits the first occupied voxel along +X", () => {
    const hit = pickVoxel([grid(0.1, [10, 0, 0], [12, 0, 0])], [0, 0.05, 0.05], ALONG_X, 100);
    expect(hit?.voxel).toEqual([10, 0, 0]);
    expect(hit?.distance).toBeCloseTo(1.0, 6);
    expect(hit).toMatchObject({ resolution: 0.1, layer: 0 });
  });

  it("returns null for a ray that misses", () => {
    expect(pickVoxel([grid(0.1, [10, 0, 0])], [0, 0.15, 0.05], ALONG_X, 100)).toBeNull();
    expect(pickVoxel([grid(0.1)], [0, 0, 0], ALONG_X, 100)).toBeNull();
    expect(pickVoxel([], [0, 0, 0], ALONG_X, 100)).toBeNull();
  });

  it("returns distance 0 when the origin is inside an occupied voxel", () => {
    const hit = pickVoxel([grid(0.1, [0, 0, 0])], [0.05, 0.05, 0.05], ALONG_X, 100);
    expect(hit).toMatchObject({ voxel: [0, 0, 0], distance: 0 });
  });

  it("handles directions with zero components without NaN", () => {
    const hit = pickVoxel([grid(0.1, [0, 10, 0])], [0, 0, 0], [0, 1, 0], 100);
    expect(hit?.voxel).toEqual([0, 10, 0]);
    expect(hit?.distance).toBeCloseTo(1.0, 6);
  });

  it("works along negative directions", () => {
    const hit = pickVoxel([grid(0.1, [-11, -11, 0])], [0, 0, 0.05], [-1, -1, 0], 100);
    expect(hit?.voxel).toEqual([-11, -11, 0]);
    expect(hit?.distance).toBeCloseTo(Math.SQRT2, 6);
  });

  it("comes from outside of the groups", () => {
    const hit = pickVoxel([grid(0.1, [10, 0, 0])], [-500, 0.05, 0.05], ALONG_X, 1000);
    expect(hit?.distance).toBeCloseTo(501, 6);
  });

  it("prefers the finest grid where two layers are occupied", () => {
    // the coarse voxel starts at 0.96, the fine one at 1.0: less than one coarse voxel behind
    const coarse = grid(0.32, [3, 0, 0]);
    const fine = grid(0.02, [50, 2, 2]);
    const hit = pickVoxel([coarse, fine], [0, 0.05, 0.05], ALONG_X, 100);
    expect(hit).toMatchObject({ resolution: 0.02, layer: 1, voxel: [50, 2, 2] });
  });

  it("takes a coarse voxel that is well in front of a fine one", () => {
    const hit = pickVoxel(
      [grid(0.32, [1, 0, 0]), grid(0.02, [50, 2, 2])],
      [0, 0.05, 0.05],
      ALONG_X,
      100,
    );
    expect(hit).toMatchObject({ resolution: 0.32, layer: 0 });
  });

  it("stops at maxDist", () => {
    const g = grid(0.1, [10, 0, 0]);
    expect(pickVoxel([g], [0, 0.05, 0.05], ALONG_X, 0.9)).toBeNull();
    expect(pickVoxel([g], [0, 0.05, 0.05], ALONG_X, 1.1)).not.toBeNull();
  });
});
