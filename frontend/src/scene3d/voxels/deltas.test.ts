import { describe, expect, it } from "vitest";
import { blockBytes, blocksOf, deltaBytes } from "../../test/voxelBytes";
import { countVoxels, cropBlocks, parseDeltas } from "./deltas";
import type { CropBox } from "./lod";

const ALL = 0xffffffff;

describe("parseDeltas", () => {
  it("reads the records with their times to the ns", () => {
    const t = 1764410400123456789n;
    const records = parseDeltas(
      deltaBytes([t, [[4, -8, 2, ALL]]], [t + 1n, []], [t + 2n, [[0, 0, 0, 5]]]),
    );
    expect(records.map((r) => r.tNs)).toEqual([t, t + 1n, t + 2n]);
    expect(records.map((r) => r.blocks && blocksOf(r.blocks))).toEqual([
      [[4, -8, 2, ALL]],
      [],
      [[0, 0, 0, 5]],
    ]);
  });

  it("reads a history break", () => {
    const [record] = parseDeltas(deltaBytes([7n, null]));
    expect(record).toEqual({ tNs: 7n, blocks: null });
  });

  it("reads an empty answer", () => {
    expect(parseDeltas(new ArrayBuffer(0))).toEqual([]);
  });

  it("refuses bytes that are cut", () => {
    const whole = deltaBytes([7n, [[0, 0, 0, 1]]]);
    expect(() => parseDeltas(whole.slice(0, 20))).toThrow();
  });
});

describe("cropBlocks", () => {
  // voxels of 0.5 m, centres at 0.25, 0.75, ...; the box holds the voxels 0 to 5 of every axis
  const box: CropBox = { min: [0, 0, 0], max: [3, 3, 3] };
  const crop = (mode: "inside" | "outside", ...blocks: [number, number, number, number][]) =>
    blocksOf(cropBlocks(blockBytes(...blocks), 0.5, box, mode));

  it("keeps the blocks of its side as they are, empty ones too", () => {
    expect(crop("inside", [0, 0, 0, ALL], [0, 0, 2, 0])).toEqual([
      [0, 0, 0, ALL],
      [0, 0, 2, 0],
    ]);
    expect(crop("outside", [8, 0, 0, ALL], [-4, 0, 0, 0])).toEqual([
      [8, 0, 0, ALL],
      [-4, 0, 0, 0],
    ]);
  });

  it("drops the blocks of the other side", () => {
    expect(crop("inside", [8, 0, 0, ALL], [-4, 0, 0, 1])).toEqual([]);
    expect(crop("outside", [0, 0, 0, ALL])).toEqual([]);
  });

  it("cuts a block on the border voxel by voxel, both sides adding up to the block", () => {
    // x 4 and 5 are inside, 6 and 7 are not
    const inside = crop("inside", [4, 0, 0, ALL]);
    const outside = crop("outside", [4, 0, 0, ALL]);
    expect(inside).toEqual([[4, 0, 0, 0x33333333]]);
    expect(outside).toEqual([[4, 0, 0, 0xcccccccc]]);
  });

  it("empties a border block whose voxels of this side are gone", () => {
    expect(crop("inside", [4, 0, 0, 0xcccccccc])).toEqual([[4, 0, 0, 0]]);
  });

  it("counts a voxel whose centre is on the border as inside, as the server does", () => {
    const thin: CropBox = { min: [0.25, 0, 0], max: [0.25, 9, 9] };
    const [block] = blocksOf(cropBlocks(blockBytes([0, 0, 0, ALL]), 0.5, thin, "inside"));
    expect(block?.[3]).toBe(0x11111111);
  });
});

describe("countVoxels", () => {
  it("counts the bits of all masks", () => {
    expect(countVoxels(new Uint8Array())).toBe(0);
    const blocks = blockBytes([-1, -1, -1, 0], [0, 0, 0, 0xffffffff], [4, 0, 0, 0x80000001]);
    expect(countVoxels(blocks)).toBe(34);
  });
});
