import { describe, expect, it } from "vitest";
import { makeSchemaContext } from "../../model/schemaContext";
import { arrowTable, f64, i64, utf8 } from "../../test/arrow";
import { at, testSchema } from "../../test/fixtures/schema";
import { valuesAt } from "./tooltip";

const ctx = makeSchemaContext(testSchema);

interface Row {
  series: string;
  s: number;
  v: number | null;
}

function table(rows: Row[], downsampled = false) {
  return arrowTable(
    {
      series: utf8(rows.map((r) => r.series)),
      t_ns: i64(rows.map((r) => at(r.s))),
      v: f64(rows.map((r) => r.v)),
      v_min: f64(rows.map((r) => (r.v === null ? null : r.v - 1))),
      v_max: f64(rows.map((r) => (r.v === null ? null : r.v + 1))),
    },
    { "rde.kind": "timeseries", "rde.downsampled": String(downsampled) },
  );
}

// vesc1_temperature: periodic, median 10 s, hold 25 s; rows 0.3 .. 50.3 s every 10 s, 30 .. 35.
const temperature = [0, 1, 2, 3, 4, 5].map((i) => ({
  series: "vesc1_temperature.data",
  s: 0.3 + 10 * i,
  v: 30 + i,
}));
// autonomy_manager_state: on change, holds until its next row.
const state = [
  { series: "autonomy_manager_state.state", s: 10, v: 1 },
  { series: "autonomy_manager_state.state", s: 200, v: 2 },
];
const tip = [{ series: "tooltip:vesc1_current.data", s: 49, v: 7 }];

const valueOf = (rows: ReturnType<typeof valuesAt>, series: string) =>
  rows.find((r) => r.series === series)?.v;

describe("tooltip", () => {
  it("valuesAt takes the previous row per series within its hold", () => {
    const t = table([...temperature, ...tip]);
    expect(valueOf(valuesAt(t, at(60), 0, ctx), "vesc1_temperature.data")).toBe(35);
    // 50.0 s: the row of 40.3 s, never the later one of 50.3 s
    expect(valueOf(valuesAt(t, at(50), 0, ctx), "vesc1_temperature.data")).toBe(34);
    // tooltip series are listed too, at their own times
    const rows = valuesAt(t, at(50), 0, ctx);
    expect(rows.map((r) => r.series)).toEqual([
      "vesc1_temperature.data",
      "tooltip:vesc1_current.data",
    ]);
    expect(rows[1]).toEqual({ series: "tooltip:vesc1_current.data", v: 7, vMin: 6, vMax: 8 });
    // before the first row: nothing
    expect(valueOf(valuesAt(t, at(0.1), 0, ctx), "vesc1_temperature.data")).toBeNull();
  });

  it("returns null when the previous row is older than the hold", () => {
    const t = table(temperature);
    expect(valueOf(valuesAt(t, at(90), 0, ctx), "vesc1_temperature.data")).toBeNull();
    // downsampled: the hold is at least the bucket width
    expect(valueOf(valuesAt(t, at(90), 40e9, ctx), "vesc1_temperature.data")).toBe(35);
    // a break row (null value) ends the previous value
    const broken = table([...temperature, { series: "vesc1_temperature.data", s: 55, v: null }]);
    expect(valueOf(valuesAt(broken, at(60), 0, ctx), "vesc1_temperature.data")).toBeNull();
  });

  it("on change series hold until the next row", () => {
    const t = table(state);
    expect(valueOf(valuesAt(t, at(170), 0, ctx), "autonomy_manager_state.state")).toBe(1);
    expect(valueOf(valuesAt(t, at(590), 0, ctx), "autonomy_manager_state.state")).toBe(2);
  });
});
