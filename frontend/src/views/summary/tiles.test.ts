import { describe, expect, it } from "vitest";
import i18n from "../../i18n";
import {
  CURRENT,
  CURRENT_ROWS,
  LINK,
  STATE,
  STATE_ROWS,
  ctx,
  summarySpec,
  summaryTable,
} from "./fixtures";
import { tilesToSvg } from "./svg";
import { tilesFromTable } from "./tiles";

const t = i18n.t;

describe("tilesFromTable", () => {
  it("numeric tile shows min mean max count with unit", () => {
    const [tile] = tilesFromTable(summaryTable(CURRENT_ROWS), summarySpec([CURRENT]), ctx, 180);
    expect(tile).toMatchObject({ field: CURRENT, title: CURRENT, unit: "A", missing: false });
    expect(tile?.stats.map((s) => [s.stat, s.value, s.text])).toEqual([
      ["min", 10, "10 A"],
      ["max", 20, "20 A"],
      ["mean", 15, "15 A"],
      ["count", 360, "360"],
    ]);
    expect(tile?.states).toEqual([]);
  });

  it("time in state tile lists states with durations and percent of window", () => {
    const [tile] = tilesFromTable(summaryTable(STATE_ROWS), summarySpec([STATE]), ctx, 180);
    expect(tile?.states).toMatchObject([
      { label: "IDLE", seconds: 10, percent: 5.6 },
      { label: "EXECUTE", seconds: 80, percent: 44.4 },
      { label: "FINISH", seconds: 10, percent: 5.6 },
      { label: "CANCEL", seconds: 80, percent: 44.4 },
    ]);
    // the colour follows the code of the state, as in the events view, not its place in the list
    expect(tile?.states.map((s) => s.code)).toEqual([0, 1, 4, 5]);
    expect(tile?.stats.map((s) => s.stat)).toEqual(["count"]);
  });

  it("bool states have the codes 0 and 1", () => {
    const table = summaryTable([
      [LINK, "count", 60],
      [LINK, "time_in_state", 164.5, "true"],
    ]);
    const [tile] = tilesFromTable(table, summarySpec([LINK]), ctx, 180);
    expect(tile?.states).toMatchObject([{ label: "true", code: 1 }]);
  });

  it("aggregate shows a single big value", () => {
    const [tile] = tilesFromTable(
      summaryTable([[CURRENT, "max", 20]]),
      summarySpec([CURRENT, "max"]),
      ctx,
      180,
    );
    expect(tile?.stats).toEqual([{ stat: "max", value: 20, text: "20 A" }]);
  });

  it("an aggregate that is one of the states reads as its label, a mean as a number", () => {
    const table = summaryTable([
      [STATE, "last", 4],
      [STATE, "mean", 2.2],
    ]);
    const tiles = tilesFromTable(table, summarySpec([STATE, "last"], [STATE, "mean"]), ctx, 180);
    expect(tiles.map((x) => x.stats[0]?.text)).toEqual(["FINISH (4)", "2.2"]);
  });

  it("the same field twice gives each tile its own rows", () => {
    const table = summaryTable([[CURRENT, "max", 20], ...CURRENT_ROWS, [CURRENT, "min", 10]]);
    const spec = summarySpec([CURRENT, "max"], [CURRENT], [CURRENT, "min"]);
    const tiles = tilesFromTable(table, spec, ctx, 180);
    expect(tiles.map((x) => x.stats.map((s) => s.stat))).toEqual([
      ["max"],
      ["min", "max", "mean", "count"],
      ["min"],
    ]);
  });

  it("marks missing fields", () => {
    const table = summaryTable(CURRENT_ROWS, ["vesc9_current.data"]);
    const tiles = tilesFromTable(table, summarySpec(["vesc9_current.data"], [CURRENT]), ctx, 180);
    expect(tiles.map((x) => [x.field, x.missing, x.stats.length])).toEqual([
      ["vesc9_current.data", true, 0],
      [CURRENT, false, 4],
    ]);
  });

  it("leaves out a value that is null", () => {
    const table = summaryTable([
      [CURRENT, "min", null],
      [CURRENT, "count", 0],
    ]);
    const [tile] = tilesFromTable(table, summarySpec([CURRENT]), ctx, 180);
    expect(tile?.stats.map((s) => s.stat)).toEqual(["count"]);
  });
});

describe("tilesToSvg", () => {
  const svg = (tiles: ReturnType<typeof tilesFromTable>, o = {}) => {
    const doc = new DOMParser().parseFromString(tilesToSvg(tiles, t, o), "image/svg+xml");
    expect(doc.querySelector("parsererror")).toBeNull();
    return doc;
  };
  const tiles = tilesFromTable(
    summaryTable([...CURRENT_ROWS, ...STATE_ROWS], ["vesc9_current.data"]),
    summarySpec([CURRENT], [STATE], ["vesc9_current.data"]),
    ctx,
    180,
  );

  it("holds every number the tiles show", () => {
    const text = svg(tiles, { footer: "Time window: 3 min" }).documentElement.textContent ?? "";
    for (const part of [CURRENT, "15 A", "EXECUTE", "1 min 20 s", "44.4 %", "Time window: 3 min"]) {
      expect(text).toContain(part);
    }
    expect(text).toContain(t("summary.not_in_session"));
  });

  it("draws the bar of the states to scale", () => {
    const widths = [...svg(tiles).querySelectorAll("[data-state]")].map((r) =>
      Number(r.getAttribute("width")),
    );
    expect(widths).toHaveLength(4);
    expect((widths[1] ?? 0) / (widths[0] ?? 1)).toBeCloseTo(8, 0);
  });

  it("puts the tiles in the columns asked for and escapes names", () => {
    const odd = [{ ...tiles[0]!, title: 'a <b> & "c"' }, ...tiles.slice(1)];
    const size = (columns: number) => {
      const el = svg(odd, { columns }).documentElement;
      return [Number(el.getAttribute("width")), Number(el.getAttribute("height"))];
    };
    const [w1 = 0, h1 = 0] = size(1);
    const [w3 = 0, h3 = 0] = size(3);
    expect(w3).toBeGreaterThan(2 * w1);
    expect(h1).toBeGreaterThan(h3);
    expect(svg(odd).documentElement.textContent).toContain('a <b> & "c"');
  });

  it("is a file of its own: no CSS variables", () => {
    expect(tilesToSvg(tiles, t)).not.toContain("var(");
  });
});
