import { describe, expect, it } from "vitest";
import { sameJson } from "./sameJson";

describe("sameJson", () => {
  it("compares by content, a missing key like undefined", () => {
    expect(sameJson({ a: [1, { b: null }], c: undefined }, { a: [1, { b: null }] })).toBe(true);
    expect(sameJson({ a: null }, {})).toBe(false);
    expect(sameJson([1, 2], [1])).toBe(false);
    expect(sameJson([], {})).toBe(false);
  });

  it("takes numbers within the tolerance only", () => {
    const third = 1000 / 3;
    const next = third + 2 ** -44; // the next double
    expect(next).not.toBe(third);
    expect(sameJson({ size: third }, { size: next })).toBe(false);
    expect(sameJson({ size: third }, { size: next }, 1e-15)).toBe(true);
    expect(sameJson({ size: 333 }, { size: 334 }, 1e-15)).toBe(false);
    expect(sameJson(0, 1e-9, 1e-15)).toBe(false);
  });
});
