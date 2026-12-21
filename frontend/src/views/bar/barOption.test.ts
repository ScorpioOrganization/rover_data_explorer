import { describe, expect, it } from "vitest";
import i18n from "../../i18n";
import type { Aggregate } from "../../model/generated/Aggregate";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { at } from "../../test/fixtures/schema";
import { TEST_SCHEMA, makeTable } from "../common2d";
import { barOption } from "./barOption";

const ctx = makeSchemaContext(TEST_SCHEMA);
const PING = "ping_2_4_ghz.data";
const CURRENT = "vesc1_current.data";
const ERRORS = "errors_counter.data";
const STATE = "autonomy_manager_state.state";
const LINK = "routerboard_base_link_2_4ghz.link_up";
const sinceStart = { utc: true, mode: "since_start" as const };

type Cell = {
  x0: number;
  x1?: number;
  value: number;
  count?: number;
  split?: string;
  label?: string;
};
const cells = (rows: Cell[]) =>
  makeTable({
    x0: rows.map((r) => r.x0),
    x1: rows.map((r) => r.x1 ?? r.x0),
    y0: rows.map(() => null),
    y1: rows.map(() => null),
    value: rows.map((r) => r.value),
    count: rows.map((r) => r.count ?? 1),
    split: rows.map((r) => r.split ?? null),
    label: rows.map((r) => r.label ?? null),
  });

function specOf(x: string, y: [string, Aggregate?][] = [], split?: string): ViewSpec {
  let spec = addFieldToSpec(emptyViewSpec("bar"), x, "x");
  for (const [field] of y) spec = addFieldToSpec(spec, field, "y");
  if (split) spec = addFieldToSpec(spec, split, "split");
  const ys = spec.encodings.y.map((e, i) => ({ ...e, aggregate: y[i]?.[1] ?? null }));
  return { ...spec, encodings: { ...spec.encodings, y: ys } };
}

/** The parts of an option the tests read. */
interface Opt {
  xAxis: {
    type: string;
    data?: string[];
    axisLabel: { formatter(v: number): string; customValues?: number[] };
  };
  yAxis: { name: string };
  legend: { show: boolean; selectedMode?: boolean };
  series: { name: string; type: string; stack?: string; data: (number[] | number | null)[] }[];
  tooltip: { formatter(p: unknown): HTMLElement | string };
}
const option = (...a: Parameters<typeof barOption>) => barOption(...a) as unknown as Opt;
const draw = (t: ReturnType<typeof cells>, spec: ViewSpec) =>
  option(t, spec, ctx, i18n.t, sinceStart);
const lines = (o: Opt, seriesIndex: number, dataIndex: number) =>
  [...(o.tooltip.formatter({ seriesIndex, dataIndex }) as HTMLElement).children].map(
    (c) => c.textContent,
  );

const minutes = cells([
  { x0: at(0), x1: at(60), value: 10, count: 120 },
  { x0: at(60), x1: at(120), value: 15, count: 120 },
]);

describe("barOption", () => {
  it("labels time bins since start", () => {
    const spec = specOf("@time", [[CURRENT]]);
    spec.encodings.x!.time_format = "since_start";
    const o = option(minutes, spec, ctx, i18n.t, { utc: true, mode: "clock" });
    expect(o.xAxis.type).toBe("time");
    expect(o.xAxis.axisLabel.formatter(at(60) / 1e6)).toBe("T+00:01:00");
    expect(o.series[0]?.data).toEqual([
      [at(0) / 1e6, at(60) / 1e6, 0, 10],
      [at(60) / 1e6, at(120) / 1e6, 0, 15],
    ]);
  });

  it("time bins follow the timeline mode without a time_format", () => {
    const spec = specOf("@time", [[CURRENT]]);
    const label = (mode: "clock" | "since_start") =>
      option(minutes, spec, ctx, i18n.t, { utc: true, mode }).xAxis.axisLabel.formatter(
        at(60) / 1e6,
      );
    expect(label("since_start")).toBe("T+00:01:00");
    // the fixture starts at 22:13:20 UTC
    expect(label("clock")).toBe("22:14:20");
  });

  it("puts the ticks of time on edges of the bins, not more than fit", () => {
    const ticks = (n: number) => {
      const rows = Array.from({ length: n }, (_, i) => ({
        x0: at(7 + 60 * i),
        x1: at(67 + 60 * i),
        value: 1,
      }));
      return draw(cells(rows), specOf("@time", [[CURRENT]])).xAxis.axisLabel.customValues;
    };
    expect(ticks(2)).toEqual([at(7) / 1e6, at(67) / 1e6, at(127) / 1e6]);
    const many = ticks(100) ?? [];
    expect(many.length).toBeLessThanOrEqual(8);
    const steps = many.slice(1).map((v, i) => v - (many[i] ?? 0));
    expect(new Set(steps).size).toBe(1);
  });

  it("several Y fields become series named by field label", () => {
    const t = cells([
      { x0: 0, x1: 10, value: 3, split: ERRORS },
      { x0: 0, x1: 10, value: 5, split: PING },
      { x0: 10, x1: 20, value: 7, split: PING },
    ]);
    const o = draw(t, specOf(CURRENT, [[PING], [ERRORS]]));
    expect(o.series.map((s) => s.name)).toEqual([PING, "Errors"]);
    expect(o.legend.show).toBe(true);
    // the places of the other bars are computed with this one, so a click must not hide it
    expect(o.legend.selectedMode).toBe(false);
    // side by side in the bin
    expect(o.series.map((s) => s.data)).toEqual([
      [
        [0, 5, 0, 5],
        [10, 15, 0, 7],
      ],
      [[5, 10, 0, 3]],
    ]);
  });

  it("stacks when style.stack is true", () => {
    const rows = [
      { x0: 0, x1: 10, value: 3, split: "a" },
      { x0: 0, x1: 10, value: -1, split: "b" },
      { x0: 0, x1: 10, value: 5, split: "c" },
    ];
    const spec = { ...specOf(CURRENT, [[PING]], STATE), style: { stack: true } };
    // values below zero stack downwards
    expect(draw(cells(rows), spec).series.map((s) => s.data[0])).toEqual([
      [0, 10, 0, 3],
      [0, 10, 0, -1],
      [0, 10, 3, 8],
    ]);
    const named = cells(rows.map((r) => ({ ...r, x1: 0, label: "IDLE" })));
    expect(draw(named, spec).series.map((s) => s.stack)).toEqual(["all", "all", "all"]);
    expect(draw(named, { ...spec, style: {} }).series[0]?.stack).toBeUndefined();
  });

  it("a label column gives an axis of categories, a missing bar is empty", () => {
    const t = cells([
      { x0: 0, value: 4, split: "a", label: "IDLE" },
      { x0: 4, value: 6, split: "a", label: "FINISH" },
      { x0: 1, value: 5, split: "b", label: "EXECUTE" },
    ]);
    const o = draw(t, specOf(STATE, [[PING]], LINK));
    expect(o.xAxis).toMatchObject({ type: "category", data: ["IDLE", "EXECUTE", "FINISH"] });
    expect(o.series.map((s) => [s.type, s.data])).toEqual([
      ["bar", [4, null, 6]],
      ["bar", [null, 5, null]],
    ]);
  });

  it("shows the Other split as translated text", () => {
    const t = cells([
      { x0: 0, x1: 1, value: 1, split: "__other__" },
      { x0: 0, x1: 1, value: 1, split: "z" },
    ]);
    expect(draw(t, specOf(CURRENT, [], STATE)).series.map((s) => s.name)).toEqual(["z", "Other"]);
  });

  it("names the value axis by what it shows", () => {
    const name = (...y: [string, Aggregate?][]) => draw(minutes, specOf("@time", y)).yAxis.name;
    expect(name([CURRENT])).toBe(`mean of ${CURRENT} (A)`);
    expect(name([CURRENT, "count"])).toBe(`count of ${CURRENT}`);
    expect(name([STATE])).toBe(`count of ${STATE}`);
    expect(name([CURRENT], [PING])).toBe("");
    expect(draw(minutes, specOf(CURRENT)).yAxis.name).toBe("Samples");
  });

  it("the tooltip names the series, the value, the samples and the bin", () => {
    const o = draw(minutes, specOf("@time", [[CURRENT]]));
    expect(lines(o, 0, 1)).toEqual([
      `mean of ${CURRENT}: 15 A`,
      "120 samples",
      "Time: T+00:01:00 to T+00:02:00",
    ]);
    const t = cells([
      { x0: 1, value: 1, count: 9, split: "a", label: "EXECUTE" },
      { x0: 0, value: 2, count: 2, split: "b", label: "IDLE" },
    ]);
    const states = draw(t, specOf(STATE, [], LINK));
    expect(lines(states, 0, 1)).toEqual(["a", "9 samples", `${STATE}: EXECUTE`]);
  });

  it("the tooltip adds the Tooltip fields of the same bar", () => {
    const spec = specOf("@time", [[CURRENT]]);
    const encoding = { ...spec.encodings.y[0]!, field: PING, aggregate: "max" as const };
    const table = cells([{ x0: at(60), x1: at(120), value: 50 }]);
    const o = barOption(minutes, spec, ctx, i18n.t, sinceStart, {
      height: 400,
      tips: [{ encoding, table }],
    }) as unknown as Opt;
    expect(lines(o, 0, 1)[1]).toBe(`max of ${PING}: 50 ms`);
    expect(lines(o, 0, 0)).toHaveLength(3);
  });

  it("finds a Tooltip value by the name of a text, whose number is its rank in one result", () => {
    const TEXT = "routerboard_base_link_2_4ghz.interface";
    const t = cells([
      { x0: 0, value: 1, label: "ether1" },
      { x0: 1, value: 2, label: "wlan1" },
      { x0: 2, value: 3, label: "wlan2" },
    ]);
    const spec = specOf(TEXT, [[CURRENT]]);
    const encoding = { ...spec.encodings.y[0]!, field: PING, aggregate: "max" as const };
    // no ping for wlan1
    const table = cells([
      { x0: 0, value: 50, label: "ether1" },
      { x0: 1, value: 70, label: "wlan2" },
    ]);
    const o = barOption(t, spec, ctx, i18n.t, sinceStart, {
      height: 400,
      tips: [{ encoding, table }],
    }) as unknown as Opt;
    expect(lines(o, 0, 1).some((l) => l?.includes(PING))).toBe(false);
    expect(lines(o, 0, 2)[1]).toBe(`max of ${PING}: 70 ms`);
  });
});
