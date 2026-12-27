import { describe, expect, it } from "vitest";
import { cropAround, minEdgeOf, planLod } from "./lod";

const budgets = { coarse: 3e6, detail: 8e6 };
const levels = [0.02, 0.08, 0.32];
const crop = cropAround([0, 0, 0], 12);

describe("planLod", () => {
  it("uses the finest level that fits the coarse budget for the whole area", () => {
    const plan = planLod({ levels, voxelsPerLevel: [9e6, 700e3, 50e3], crop: null, budgets });
    expect(plan).toEqual({ coarse: { lod: 1, crop: null, mode: "all" }, detail: null });
  });

  it("falls back to the last level when none fits", () => {
    const plan = planLod({ levels, voxelsPerLevel: [9e8, 9e7, 9e6], crop: null, budgets });
    expect(plan.coarse.lod).toBe(2);
  });

  it("adds a detail crop only when a crop box is given and lod 0 is finer than the coarse lod", () => {
    const big = { levels, voxelsPerLevel: [9e6, 700e3, 50e3], budgets };
    expect(planLod({ ...big, crop }).detail).toEqual({ lod: 0, crop });
    expect(planLod({ ...big, crop: null }).detail).toBeNull();
    // the whole map fits at full detail
    const small = planLod({ levels, voxelsPerLevel: [1e6, 1e5, 1e4], crop, budgets });
    expect(small).toEqual({ coarse: { lod: 0, crop: null, mode: "all" }, detail: null });
    // a level that collapsed to the recorded resolution is not coarser
    const collapsed = planLod({
      levels: [0.08, 0.08, 0.32],
      voxelsPerLevel: [Infinity, 1e6, 1e5],
      crop,
      budgets,
    });
    expect(collapsed.detail).toBeNull();
  });

  it("uses outside mode for the coarse layer when a detail layer exists", () => {
    const plan = planLod({ levels, voxelsPerLevel: [9e6, 700e3, 50e3], crop, budgets });
    expect(plan.coarse).toEqual({ lod: 1, crop, mode: "outside" });
  });

  it("draws no detail with a detail budget of 0", () => {
    const none = { coarse: 3e6, detail: 0 };
    const plan = planLod({ levels, voxelsPerLevel: [9e6, 7e5, 5e4], crop, budgets: none });
    expect(plan.detail).toBeNull();
    expect(plan.coarse.mode).toBe("all");
  });
});

describe("planLod with a smallest edge", () => {
  const small = { levels, voxelsPerLevel: [1e6, 1e5, 1e4], budgets, crop: null };

  it("takes no level finer than that, also when a finer one fits", () => {
    expect(planLod({ ...small, minEdge: 0.08 }).coarse.lod).toBe(1);
    const boxed = planLod({ ...small, crop, minEdge: 0.08 });
    expect(boxed).toEqual({
      coarse: { lod: 1, crop, mode: "outside" },
      detail: { lod: 0, crop },
    });
  });

  it("still keeps to the budget", () => {
    const big = { ...small, voxelsPerLevel: [9e8, 9e7, 1e4] };
    expect(planLod({ ...big, minEdge: 0.08 }).coarse.lod).toBe(2);
  });

  it("takes the coarsest level when the map has none that coarse", () => {
    const one = { levels: [0.02], voxelsPerLevel: [10], budgets, crop, minEdge: 0.08 };
    expect(planLod(one)).toEqual({ coarse: { lod: 0, crop: null, mode: "all" }, detail: null });
  });

  it("is 0.08 m unless the full detail is asked for everywhere", () => {
    expect(minEdgeOf("downsampled")).toBe(0.08);
    expect(minEdgeOf("near")).toBe(0.08);
    expect(minEdgeOf("full")).toBe(0);
  });
});

describe("cropAround", () => {
  it("is a cube of the given edge centered on the point", () => {
    expect(cropAround([1, 2, 3], 4)).toEqual({ min: [-1, 0, 1], max: [3, 4, 5] });
  });
});
