import { describe, expect, it } from "vitest";
import { gapAt, nearestValidTime, type ValiditySpan } from "./validity";

const S = 1e9;
const span = (from: number, to: number, reason: string | null = null): ValiditySpan => ({
  t0_ns: from * S,
  t1_ns: to * S,
  valid: reason === null,
  reason,
});
const SPANS = [span(2, 4), span(4, 6, "sequence_gap"), span(6, 8)];

describe("gapAt", () => {
  it("is null inside a valid interval, and at the end of the last one", () => {
    for (const t of [2, 3, 7, 8]) expect(gapAt(SPANS, t * S)).toBeNull();
  });

  it("names the invalid interval, which holds its start and not its end", () => {
    const gap = { reason: "sequence_gap", t0Ns: 4 * S, t1Ns: 6 * S };
    expect(gapAt(SPANS, 4 * S)).toEqual(gap);
    expect(gapAt(SPANS, 5 * S)).toEqual(gap);
    expect(gapAt(SPANS, 6 * S)).toBeNull();
  });

  it("knows the time before the first and after the last voxel message", () => {
    expect(gapAt(SPANS, 1 * S)).toEqual({ reason: "no_initial_full", t0Ns: 0, t1Ns: 2 * S });
    expect(gapAt(SPANS, 9 * S)).toEqual({ reason: "no_data", t0Ns: 8 * S, t1Ns: null });
  });

  it("says nothing without intervals", () => {
    expect(gapAt([], S)).toBeNull();
  });
});

describe("nearestValidTime", () => {
  it("is just inside the closer valid interval", () => {
    expect(nearestValidTime(SPANS, 4.5 * S)).toBe(4 * S - 1000);
    expect(nearestValidTime(SPANS, 5.5 * S)).toBe(6 * S + 1000);
    expect(nearestValidTime(SPANS, 1 * S)).toBe(2 * S + 1000);
    expect(nearestValidTime(SPANS, 9 * S)).toBe(8 * S - 1000);
  });

  it("stays inside an interval as short as the step", () => {
    expect(nearestValidTime([{ t0_ns: 100, t1_ns: 300, valid: true, reason: null }], 0)).toBe(200);
  });

  it("is null without a valid interval", () => {
    expect(nearestValidTime([span(2, 4, "no_initial_full")], 3 * S)).toBeNull();
  });
});
