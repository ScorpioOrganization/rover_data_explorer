import { describe, expect, it } from "vitest";
import { viridis } from "./colors";

const bytes = (t: number) => viridis(t).map((c) => Math.round(c * 255));

describe("viridis", () => {
  it("starts at 440154 and ends at fde725", () => {
    expect(bytes(0)).toEqual([68, 1, 84]);
    expect(bytes(1)).toEqual([253, 231, 37]);
  });

  it("is linear between the stops and clamps t", () => {
    // half way between #440154 and #472d7b
    expect(bytes(1 / 16)).toEqual([70, 23, 104]);
    expect(bytes(-1)).toEqual(bytes(0));
    expect(bytes(2)).toEqual(bytes(1));
    expect(bytes(Number.NaN)).toEqual(bytes(0));
  });
});
