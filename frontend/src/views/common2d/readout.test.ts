import type { Table } from "apache-arrow";
import { describe, expect, it } from "vitest";
import type { Aggregate } from "../../model/generated/Aggregate";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec } from "../../model/viewSpec";
import { at } from "../../test/fixtures/schema";
import { defaults } from "../map2d/defaults";
import { colorValue, readoutLines } from "./index";
import { TEST_SCHEMA } from "./testSchema";
import { makeTable } from "./testTables";

const ctx = makeSchemaContext(TEST_SCHEMA);
const ns = (s: number) => BigInt(at(s));

const points = {
  x: [0, 10, 500],
  y: [0, 5, 0],
  color: [1, null, 3],
  segment: [0, 0, 1],
  t_ns: [ns(0), ns(1), ns(100)],
};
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

describe("colorValue", () => {
  it("Time as colour is seconds since the session start", () => {
    expect(colorValue(at(12), defaults(ctx), ctx)).toBeCloseTo(12, 5);
  });
});

describe("readoutLines", () => {
  it("the tooltip of a cell names value, unit, aggregation and count", () => {
    const spec = addFieldToSpec(defaults(ctx), "routerboard_base_link_2_4ghz.signal_dbm", "color");
    const color = spec.encodings.color;
    const binned = {
      ...spec,
      encodings: { ...spec.encodings, color: color && { ...color, aggregate: "min" as const } },
    };
    const text = readoutLines(heat, 0, binned, ctx, 1, [], (n) => String(n)).join("\n");
    expect(text).toContain("-60.5 dBm");
    expect(text).toMatch(/^min of /m);
    expect(text).toContain("4 samples");
  });

  const tip = (field: string, aggregate: Aggregate | null, table: Table) => ({
    encoding: { field, aggregate, bin: null, time_format: null, use_stamp: false },
    table,
  });

  it("the tooltip of a point lists the Tooltip fields of its row", () => {
    const spec = defaults(ctx);
    const meta = { "rde.base_entry": "robot_pose" };
    const t_ns = [ns(0), ns(1), ns(100)];
    const main = makeTable({ ...points, t_ns }, meta);
    const read = (table: Table) =>
      readoutLines(main, 1, spec, ctx, 1, [tip("ping_2_4_ghz.data", null, table)], () => "12:00");
    const color = [5, 6, null];
    const text = read(makeTable({ ...points, color, t_ns }, meta)).join("\n");
    expect(text).toContain("12:00");
    expect(text).toContain("ping_2_4_ghz.data: 6 ms");
    // other rows, also when there are as many of them, and another base topic say nothing
    const later = [ns(1), ns(2), ns(101)];
    expect(
      read(makeTable({ x: [0], y: [0], segment: [0], color: [5], t_ns: [ns(0)] }, meta)).join(),
    ).not.toContain("ping");
    expect(read(makeTable({ ...points, color, t_ns: later }, meta)).join()).not.toContain("ping");
    const other = { "rde.base_entry": "ping_2_4_ghz" };
    expect(read(makeTable({ ...points, color, t_ns }, other)).join()).not.toContain("ping");
  });

  it("the tooltip of a cell names the aggregation of each Tooltip field", () => {
    const signal = "routerboard_base_link_2_4ghz.signal_dbm";
    const spec = addFieldToSpec(defaults(ctx), signal, "color");
    const color = spec.encodings.color;
    const binned = {
      ...spec,
      encodings: { ...spec.encodings, color: color && { ...color, aggregate: "min" as const } },
    };
    const of = (value: number) => makeTable({ ...cells, value: [value, value] });
    const read = (...tips: ReturnType<typeof tip>[]) =>
      readoutLines(heat, 0, binned, ctx, 1, tips, () => "");
    const lines = read(tip(signal, "max", of(-50)), tip(signal, "count", of(7)));
    expect(lines).toContain(`min of ${signal}: -60.5 dBm`);
    expect(lines).toContain(`max of ${signal}: -50 dBm`);
    expect(lines).toContain(`count of ${signal}: 7`);
    // larger cells of the other query start at the same corner
    const raised = makeTable({ ...cells, x1: [4, 14], y1: [4, 8], value: [-1, -1] });
    expect(read(tip(signal, "max", raised)).join()).not.toContain("max");
  });
});
