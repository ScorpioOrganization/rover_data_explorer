import { describe, expect, it } from "vitest";
import i18n from "../../i18n";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { TEST_SCHEMA, makeTable } from "../common2d";
import { fillEnumBins, histogramOption } from "./histogramOption";

const ctx = makeSchemaContext(TEST_SCHEMA);
const STATE = "autonomy_manager_state.state";
const LINK = "routerboard_base_link_2_4ghz.link_up";
const V = "probe.v";
const specOf = (x: string, style: object = {}): ViewSpec =>
  ({ ...addFieldToSpec(emptyViewSpec("histogram"), x, "x"), style }) as ViewSpec;

const bins = (rows: [x0: number, x1: number, count: number, label?: string][]) =>
  makeTable({
    x0: rows.map((r) => r[0]),
    x1: rows.map((r) => r[1]),
    y0: rows.map(() => null),
    y1: rows.map(() => null),
    value: rows.map((r) => r[2]),
    count: rows.map((r) => r[2]),
    split: rows.map(() => null),
    label: rows.map((r) => r[3] ?? null),
  });

interface Opt {
  xAxis: { type: string; data?: string[] };
  yAxis: { name: string };
  series: { data: unknown[] }[];
  tooltip: { formatter(p: unknown): HTMLElement };
}
const draw = (t: ReturnType<typeof bins>, spec: ViewSpec) =>
  histogramOption(t, spec, ctx, i18n.t, { utc: true, mode: "clock" }) as unknown as Opt;

// the states of the fixture m3_bins: 0, 1, 2, 1, 5, 1
const states = bins([
  [0, 0, 1, "IDLE"],
  [1, 1, 3, "EXECUTE"],
  [2, 2, 1, "HALT"],
  [5, 5, 1, "CANCEL"],
]);

describe("histogramOption", () => {
  it("enum histogram shows every label in code order", () => {
    const o = draw(states, specOf(STATE));
    expect(o.xAxis).toMatchObject({
      type: "category",
      data: ["IDLE", "EXECUTE", "HALT", "RESUME", "FINISH", "CANCEL"],
    });
    expect(o.series.map((s) => s.data)).toEqual([[1, 3, 1, 0, 0, 1]]);
    expect(o.yAxis.name).toBe("Samples");
  });

  it("a bool histogram shows both values", () => {
    const o = draw(bins([[1, 1, 4, "true"]]), specOf(LINK));
    expect(o.xAxis.data).toEqual(["false", "true"]);
    expect(o.series[0]?.data).toEqual([0, 4]);
  });

  it("numeric bars span x0 to x1", () => {
    const o = draw(
      bins([
        [-90, -80, 1],
        [-70, -60, 2],
      ]),
      specOf(V),
    );
    expect(o.xAxis.type).toBe("value");
    expect(o.series[0]?.data).toEqual([
      [-90, -80, 0, 1],
      [-70, -60, 0, 2],
    ]);
  });

  it("normalize shows percent", () => {
    const o = draw(states, specOf(STATE, { normalize: true }));
    const data = o.series[0]?.data as number[];
    expect(data[1]).toBeCloseTo(50);
    expect(data.reduce((a, b) => a + b, 0)).toBeCloseTo(100);
    expect(o.yAxis.name).toBe("Samples (%)");
    const el = o.tooltip.formatter({ seriesIndex: 0, dataIndex: 1 });
    expect([...el.children].map((c) => c.textContent)).toEqual([
      "50 %",
      "3 samples",
      `${STATE}: EXECUTE`,
    ]);
  });

  it("keeps a code without a label and fills only between the known ones", () => {
    const cell = (x0: number, count: number) => ({
      x0,
      x1: x0,
      y0: null,
      y1: null,
      value: count,
      count,
      split: null,
      label: null,
    });
    const filled = fillEnumBins(
      [cell(9, 2), cell(1, 3)],
      [
        [0, "A"],
        [1, "B"],
      ],
    );
    expect(filled.map((c) => [c.x0, c.count, c.value, c.label])).toEqual([
      [0, 0, 0, "A"],
      [1, 3, 3, "B"],
      [9, 2, 2, null],
    ]);
  });
});
