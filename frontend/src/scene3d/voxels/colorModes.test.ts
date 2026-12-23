import { describe, expect, it } from "vitest";
import { viridis } from "../colors";
import { timeBucketTints, timeBuckets } from "./colorModes";

describe("timeBucketTints", () => {
  it("returns 32 distinct colors", () => {
    const tints = timeBucketTints(32);
    expect(tints).toHaveLength(32);
    expect(new Set(tints.map(String)).size).toBe(32);
    expect(tints[0]).toEqual(viridis(0));
    expect(tints[31]).toEqual(viridis(1));
  });

  it("has a color for a single bucket", () => {
    expect(timeBucketTints(1)).toEqual([viridis(0)]);
  });
});

describe("timeBuckets", () => {
  it("covers every second once, without holes", () => {
    const buckets = timeBuckets(3600, 32);
    expect(buckets).toHaveLength(32);
    expect(buckets[0]?.from).toBe(0);
    buckets.slice(1).forEach((b, i) => expect(b.from).toBe(buckets[i]?.to));
    // a voxel first seen in the second the segment ends in belongs to the last bucket
    expect(buckets.at(-1)?.to).toBe(3601);
  });

  it("has fewer buckets than asked for in a short segment, none of them empty", () => {
    expect(timeBuckets(2.5, 32)).toEqual([
      { from: 0, to: 1 },
      { from: 1, to: 2 },
      { from: 2, to: 3 },
    ]);
  });

  it("stays within the seconds the server counts", () => {
    expect(timeBuckets(1e6, 32).at(-1)?.to).toBe(65_535);
  });
});
