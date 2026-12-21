import { describe, expect, it } from "vitest";
import { withNotes } from "./imageNotes";

const option = { grid: { left: 64, bottom: 44 }, series: [] };

describe("withNotes", () => {
  it("leaves an image without notes as it is", () => {
    expect(withNotes(option, [], 400, 300)).toEqual({ option, height: 300 });
  });

  it("adds a line per note below the chart, which keeps its size", () => {
    const one = withNotes(option, ["2 of 9 points"], 400, 300);
    const two = withNotes(option, ["2 of 9 points", "Cells are 4 m"], 400, 300);
    expect(one.option.title).toMatchObject({ text: "2 of 9 points" });
    expect(two.option.title).toMatchObject({ text: "2 of 9 points\nCells are 4 m" });
    expect(two.height).toBeGreaterThan(one.height);
    for (const { option: o, height } of [one, two]) {
      expect(height - (o.grid as { bottom: number }).bottom).toBe(300 - 44);
      expect(o.grid).toMatchObject({ left: 64 });
    }
  });

  it("takes a chart that has no result yet", () => {
    expect(withNotes({}, ["a"], 400, 300).option.title).toMatchObject({ text: "a" });
  });

  it("breaks a note that is wider than the image", () => {
    const words = Array.from({ length: 40 }, (_, i) => `word${i}`);
    const { option: o, height } = withNotes(option, [words.join(" ")], 200, 300);
    const lines = (o.title as { text: string }).text.split("\n");
    expect(lines.length).toBeGreaterThan(3);
    expect(lines.join(" ")).toBe(words.join(" "));
    expect(height).toBeGreaterThanOrEqual(300 + 16 * lines.length);
  });
});
