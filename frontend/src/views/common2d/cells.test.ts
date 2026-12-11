import i18n from "i18next";
import { describe, expect, it } from "vitest";
import "../../i18n";
import { cellsFromTable, splitName } from "./cells";
import { makeTable } from "./testTables";

const t = i18n.t;

function binTable(counts: bigint[]) {
  return makeTable({
    x0: counts.map((_, i) => i * 2),
    x1: counts.map((_, i) => i * 2 + 2),
    y0: counts.map(() => null),
    y1: counts.map(() => null),
    value: counts.map((c) => Number(c) * 1.5),
    count: counts,
    split: counts.map((_, i) => (i === 0 ? null : "a")),
    label: counts.map((_, i) => (i === 1 ? "IDLE" : null)),
  });
}

describe("cellsFromTable", () => {
  it("never invents cells", () => {
    const cells = cellsFromTable(binTable([1n, 3n, 2n]));
    expect(cells).toHaveLength(3);
    expect(cells.every((c) => c.count > 0)).toBe(true);
  });

  it("reads every column of a row", () => {
    expect(cellsFromTable(binTable([1n, 3n]))[1]).toEqual({
      x0: 2,
      x1: 4,
      y0: null,
      y1: null,
      value: 4.5,
      count: 3,
      split: "a",
      label: "IDLE",
    });
  });

  it("leaves out cells below minCount", () => {
    const cells = cellsFromTable(binTable([1n, 3n, 2n]), 2);
    expect(cells.map((c) => c.count)).toEqual([3, 2]);
  });

  it("reads y bounds of a 2D heatmap", () => {
    const t = makeTable({
      x0: [0],
      x1: [2],
      y0: [4],
      y1: [6],
      value: [-70],
      count: [2n],
      split: [null],
      label: [null],
    });
    expect(cellsFromTable(t)[0]).toMatchObject({ y0: 4, y1: 6, split: null, label: null });
  });
});

describe("splitName", () => {
  it("names the overflow split and the missing split", () => {
    expect([null, "__other__", "vesc1_current.data"].map((v) => splitName(v, t))).toEqual([
      "",
      "Other",
      "vesc1_current.data",
    ]);
  });
});
