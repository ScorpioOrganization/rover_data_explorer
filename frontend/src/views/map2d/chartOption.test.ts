import { describe, expect, it } from "vitest";
import { makeSchemaContext } from "../../model/schemaContext";
import { at } from "../../test/fixtures/schema";
import { TEST_SCHEMA, makeTable } from "../common2d";
import { dataBounds, keepZoom, mainRows } from "./chartOption";
import { defaults } from "./defaults";
import { readStyle } from "./style";
import { addFieldToSpec } from "../../model/viewSpec";

const ctx = makeSchemaContext(TEST_SCHEMA);
const ns = (s: number) => BigInt(at(s));

const points = {
  x: [0, 10, 500],
  y: [0, 5, 0],
  color: [1, null, 3],
  segment: [0, 0, 1],
  t_ns: [ns(0), ns(1), ns(100)],
};
const path = makeTable(points);
const cells = {
  x0: [0, 10],
  x1: [2, 12],
  y0: [0, 4],
  y1: [2, 6],
  value: [-60.5, -90],
  count: [4, 9],
  split: [null, null],
  label: [null, null],
};
const heat = makeTable(cells);

describe("chartOption", () => {
  it("keeps the row of each drawn point next to the null rows between segments", () => {
    const spec = addFieldToSpec(defaults(ctx), "vesc1_current.data", "color");
    expect(mainRows(path, spec, ctx, readStyle(null))).toEqual([
      [0, 0, 1, 0],
      [10, 5, null, 1],
      [null, null, null, null],
      [500, 0, 3, 2],
    ]);
  });

  it("clamps the colour to a fixed range, not the value", () => {
    const spec = addFieldToSpec(defaults(ctx), "vesc1_current.data", "color");
    const rows = mainRows(path, spec, ctx, readStyle({ color_range: [0, 2] }));
    expect(rows.map((r) => r[2])).toEqual([1, null, null, 2]);
  });

  it("bounds hold the data, the overlays and the markers", () => {
    const o = makeTable({ x: [-20], y: [30], segment: [0], t_ns: [ns(0)] });
    expect(dataBounds(path, [o], [{ label: "Base", x: 0, y: -7 }])).toEqual({
      x: [-20, 500],
      y: [-7, 30],
    });
    expect(dataBounds(heat, [], [])).toEqual({ x: [0, 12], y: [0, 6] });
  });

  it("a zoom stays at its place with equal scales after a resize", () => {
    const full = { x: [0, 100], y: [0, 50] } as { x: [number, number]; y: [number, number] };
    // 20 m wide around (90, 10): the plot is 2 to 1
    expect(keepZoom({ x: [80, 100], y: [5, 15] }, full)).toEqual({ x: [80, 100], y: [5, 15] });
    // a square plot now
    const square = { x: [0, 100], y: [-25, 75] } as typeof full;
    expect(keepZoom({ x: [80, 100], y: [5, 15] }, square)).toEqual({ x: [80, 100], y: [0, 20] });
    // one axis stopped at its edge while the other went on: the larger part counts
    expect(keepZoom({ x: [0, 20], y: [10, 30] }, full)).toEqual({ x: [0, 40], y: [10, 30] });
    // outside the new bounds: moved inside
    expect(keepZoom({ x: [180, 200], y: [5, 15] }, full).x).toEqual([80, 100]);
    expect(keepZoom({ x: [0, 900], y: [0, 450] }, full)).toEqual(full);
    expect(keepZoom(null, full)).toEqual(full);
  });
});
