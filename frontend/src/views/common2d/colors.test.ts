import { describe, expect, it } from "vitest";
import { VIRIDIS, categoricalColor } from "./colors";

describe("VIRIDIS", () => {
  it("has 9 stops from dark blue to yellow", () => {
    expect(VIRIDIS).toHaveLength(9);
    expect(VIRIDIS[0]).toBe("#440154");
    expect(VIRIDIS[8]).toBe("#fde725");
    for (const c of VIRIDIS) expect(c).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("categoricalColor", () => {
  it("uses --rde-c1 to --rde-c8 and cycles", () => {
    expect(categoricalColor(0)).toBe("var(--rde-c1)");
    expect(categoricalColor(7)).toBe("var(--rde-c8)");
    expect(categoricalColor(8)).toBe("var(--rde-c1)");
    expect(categoricalColor(17)).toBe("var(--rde-c2)");
  });

  it("handles negative indices", () => {
    expect(categoricalColor(-1)).toBe("var(--rde-c8)");
  });
});
