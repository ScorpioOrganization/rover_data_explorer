import { describe, expect, it } from "vitest";
import i18n from "../../i18n";
import type { Aggregate } from "../../model/generated/Aggregate";
import { categoricalColor } from "../common2d";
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
import { fit, textWidth, wrap } from "./textFit";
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

  it("a field without a record in the window has no statistics, a count asked for is 0", () => {
    const table = summaryTable([
      [CURRENT, "min", null],
      [CURRENT, "max", null],
      [CURRENT, "mean", null],
      [CURRENT, "count", 0],
      [CURRENT, "count", 0],
    ]);
    const tiles = tilesFromTable(table, summarySpec([CURRENT], [CURRENT, "count"]), ctx, 180);
    expect(tiles.map((x) => x.stats.map((s) => s.text))).toEqual([[], ["0"]]);
  });

  it("default statistics never take the row of the next tile of the field", () => {
    const stats = (rows: Parameters<typeof summaryTable>[0], ...y: [string, Aggregate?][]) =>
      tilesFromTable(summaryTable(rows), summarySpec(...y), ctx, 180).map((x) => [
        ...x.stats.map((s) => s.stat),
        ...x.states.map((s) => s.label),
      ]);
    const all = ["min", "max", "mean", "count"];
    const median: [string, string, number] = [CURRENT, "median", 15];
    expect(stats([...CURRENT_ROWS, median], [CURRENT], [CURRENT, "median"])).toEqual([
      all,
      ["median"],
    ]);
    expect(
      stats([...CURRENT_ROWS, median, ...CURRENT_ROWS], [CURRENT], [CURRENT, "median"], [CURRENT]),
    ).toEqual([all, ["median"], all]);
    expect(stats([...STATE_ROWS, [STATE, "last", 4]], [STATE], [STATE, "last"])).toEqual([
      ["count", "IDLE", "EXECUTE", "FINISH", "CANCEL"],
      ["last"],
    ]);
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
    expect((widths[1] ?? 0) / (widths[0] ?? 1)).toBeCloseTo(44.4 / 5.6, 1);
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

  it("colours a state as the view does, also a negative code", () => {
    const root = document.documentElement.style;
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8]) root.setProperty(`--rde-c${i}`, `#00000${i}`);
    const state = { label: "LOST", code: -1, seconds: 90, percent: 50 };
    const [fill] = [...svg([{ ...tiles[1]!, states: [state] }]).querySelectorAll("[data-state]")];
    expect(categoricalColor(-1)).toBe("var(--rde-c8)");
    expect(fill?.getAttribute("fill")).toBe("#000008");
    document.documentElement.removeAttribute("style");
  });

  it("keeps long texts inside the tile and apart from each other", () => {
    const long = "AUTONOMOUS_NAVIGATION_WITH_OBSTACLE_AVOIDANCE (7)";
    const state = { label: long, code: 1, seconds: 45_296, percent: 100 };
    const odd = [
      { ...tiles[0]!, title: "W".repeat(60), stats: [{ stat: "last", value: 7, text: long }] },
      { ...tiles[0]!, stats: [...tiles[0]!.stats, { stat: "last", value: 7, text: long }] },
      { ...tiles[1]!, states: [state] },
    ];
    for (const tile of svg(odd, { columns: 3 }).querySelectorAll("g")) {
      const width = Number(tile.querySelector("rect")?.getAttribute("width"));
      const boxes = [...tile.querySelectorAll("text")].map((el) => {
        const size = Number(el.getAttribute("font-size") ?? 12);
        const length = textWidth(el.textContent ?? "", size, el.hasAttribute("font-weight"));
        const x = Number(el.getAttribute("x"));
        const end = el.getAttribute("text-anchor") === "end";
        return { y: el.getAttribute("y"), from: end ? x - length : x, to: end ? x : x + length };
      });
      for (const [i, a] of boxes.entries()) {
        expect(a.from).toBeGreaterThanOrEqual(0);
        expect(a.to).toBeLessThanOrEqual(width);
        for (const b of boxes.slice(i + 1)) {
          if (a.y === b.y) expect(a.to <= b.from || b.to <= a.from).toBe(true);
        }
      }
    }
  });

  it("drops characters an XML file cannot hold", () => {
    const text = svg([{ ...tiles[0]!, title: "a\u0000b\u001bc\ud800d" }]).documentElement
      .textContent;
    expect(text).toContain("abcd");
  });

  it("is a file of its own: no CSS variables", () => {
    expect(tilesToSvg(tiles, t)).not.toContain("var(");
  });
});

describe("textFit", () => {
  it("cuts and wraps between characters, never inside one", () => {
    const rovers = "\u{1F916}".repeat(10);
    expect(fit(rovers, 60, 12)).toMatch(/^(\u{1F916})+\.\.\.$/u);
    expect(fit("short", 200, 12)).toBe("short");
    const lines = wrap(rovers, 40, 12);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join("")).toBe(rovers);
    for (const line of lines) expect(textWidth(line, 12)).toBeLessThanOrEqual(40);
  });
});
