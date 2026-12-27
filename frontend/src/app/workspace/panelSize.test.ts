import { describe, expect, it } from "vitest";
import { maxPerRow, reportDockWidth } from "./panelSize";

describe("maxPerRow", () => {
  it("is not limited while no width is known", () => {
    expect(maxPerRow()).toBe(Number.POSITIVE_INFINITY);
  });

  it("counts the views that fit side by side, at least one", () => {
    reportDockWidth(787);
    expect(maxPerRow()).toBe(2);
    reportDockWidth(200);
    expect(maxPerRow()).toBe(1);
    // a hidden or unmeasured dock keeps the last width
    reportDockWidth(0);
    expect(maxPerRow()).toBe(1);
  });
});
