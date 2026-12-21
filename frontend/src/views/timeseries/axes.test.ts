import { beforeEach, describe, expect, it } from "vitest";
import "../../app/plugins";
import { addFieldChecked, addToShelf, shelfDef } from "../../builder/shelfLogic";
import { wizardToSpec } from "../../builder/wizard/wizardToSpec";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { emptyViewSpec, removeFieldFromSpec } from "../../model/viewSpec";
import { testSchema } from "../../test/fixtures/schema";
import { enc, openTestSession, specOf } from "../../test/viewTypes";
import { axisChoices, keepAxesValid, moveToAxis, usedAxes } from "./axes";
import { timeSeriesType } from "./index";
import { axisOf, readStyle } from "./style";

/** The test session with a topic per unit: link.bps, link.rx (bit/s), ping.ms, radio.dbm, .. */
const UNITS: [string, string | null][] = [
  ["link.bps", "bit/s"],
  ["link.rx", "bit/s"],
  ["ping.ms", "ms"],
  ["radio.dbm", "dBm"],
  ["battery.volt", "V"],
  ["motor.temp", "°C"],
  ["count.data", null],
];
const like = testSchema.topics.find((t) => t.entry === "vesc1_current");
if (!like) throw new Error("no topic vesc1_current");
const ctx = makeSchemaContext({
  ...testSchema,
  topics: [
    ...testSchema.topics,
    ...UNITS.map(([field, unit]) => ({
      ...like,
      entry: field.split(".")[0] as string,
      fields: like.fields.map((f) => ({ ...f, field, unit })),
    })),
  ],
});
const STATE = "autonomy_manager_state.state"; // an enum

beforeEach(() => openTestSession());

/** The fields added one after another as a double click in the data tree does. */
const added = (...fields: string[]) =>
  fields.reduce<ViewSpec>((spec, field) => {
    const r = addFieldChecked(spec, field, ctx);
    if (!("spec" in r)) throw new Error(r.refused);
    return r.spec;
  }, emptyViewSpec("timeseries"));
const axesOf = (spec: ViewSpec) =>
  spec.encodings.y.map((y) => axisOf(readStyle(spec.style), y.field));
/** The spec after an edit in the inspector, which removes what no longer fits. */
const kept = (spec: ViewSpec) => timeSeriesType.keepStyleValid?.(spec, ctx) ?? spec;

describe("the axis of an added field", () => {
  it("a field with another unit gets the next axis", () => {
    expect(axesOf(added("link.bps", "ping.ms", "radio.dbm", "battery.volt"))).toEqual([0, 1, 2, 3]);
  });

  it("a field with the unit of an axis joins that axis", () => {
    expect(axesOf(added("link.bps", "ping.ms", "link.rx", "vesc1_current.data"))).toEqual([
      0, 1, 0, 2,
    ]);
  });

  it("a fifth unit goes to the left axis", () => {
    const spec = added("link.bps", "ping.ms", "radio.dbm", "battery.volt", "motor.temp");
    expect(axesOf(spec)).toEqual([0, 1, 2, 3, 0]);
  });

  it("no unit is a unit of its own and an enum gets its own axis", () => {
    expect(axesOf(added("link.bps", "count.data", STATE))).toEqual([0, 1, 2]);
  });

  it("a field the session does not have shares its axis with nothing", () => {
    const other = specOf("timeseries", { y: [enc("gone.data")] });
    const r = addFieldChecked(other, "count.data", ctx);
    expect("spec" in r && axesOf(r.spec)).toEqual([0, 1]);
  });

  it("a view of one unit keeps an empty style", () => {
    expect(added("link.bps", "link.rx").style).toEqual({});
  });

  it("does not change the axes of the fields that are there", () => {
    // a view of 0.1: two units on the left axis
    const old = specOf("timeseries", { y: [enc("link.bps"), enc("ping.ms")] });
    const r = addFieldChecked(old, "radio.dbm", ctx);
    expect("spec" in r && axesOf(r.spec)).toEqual([0, 0, 1]);
    // a field that is there already
    const again = addFieldChecked(old, "ping.ms", ctx);
    expect("spec" in again && again.spec.style).toEqual(old.style);
  });

  it("every gesture that adds a Y field sets its axis", () => {
    // drop on the Y shelf and its "+"
    const shelf = ["link.bps", "ping.ms"].reduce<ViewSpec>(
      (s, f) => addToShelf(s, f, "y", shelfDef(s, "y"), ctx),
      emptyViewSpec("timeseries"),
    );
    expect(axesOf(shelf)).toEqual([0, 1]);
    // data tree and a drop on the view: added() above; the guided setup:
    expect(
      axesOf(
        wizardToSpec({ goal: "over_time", fields: ["link.bps", "ping.ms", "radio.dbm"] }, ctx),
      ),
    ).toEqual([0, 1, 2]);
    // the mark Line on a view of another kind
    const table = specOf("table", { y: [enc("link.bps"), enc("ping.ms"), enc("link.rx")] });
    const line = timeSeriesType.marks[0];
    expect(line && axesOf(line.apply(table, ctx))).toEqual([0, 1, 0]);
    // but a time series stays as it is
    const old = specOf("timeseries", { y: [enc("link.bps"), enc("ping.ms")] });
    expect(line && axesOf(line.apply(old, ctx))).toEqual([0, 0]);
    // the Tooltip shelf has no axis
    expect(addToShelf(old, "radio.dbm", "tooltip", shelfDef(old, "tooltip"), ctx).style).toEqual(
      {},
    );
  });
});

describe("no gaps", () => {
  const four = {
    ...added("link.bps", "ping.ms", "radio.dbm", "battery.volt"),
  };
  const styled: ViewSpec = {
    ...four,
    style: {
      ...four.style,
      other: 1,
      yLabel: ["rate", null, "signal", null],
      yRange: [
        [null, null],
        [0, 5],
        [-90, -40],
        [20, 26],
      ],
    },
  };

  it("removing a field forgets its axis", () => {
    const spec = kept(removeFieldFromSpec(four, "y", 3));
    expect(readStyle(spec.style).axes).not.toHaveProperty(["battery.volt"]);
    // added again it is placed anew
    const r = addFieldChecked(kept(removeFieldFromSpec(spec, "y", 1)), "battery.volt", ctx);
    expect("spec" in r && axesOf(r.spec)).toEqual([0, 2, 1]);
  });

  it("the outer axis takes the place of an empty inner one with its label and range", () => {
    const noRate = kept(removeFieldFromSpec(styled, "y", 0));
    expect(axesOf(noRate)).toEqual([1, 0, 3]); // ping, signal, battery
    expect(noRate.style).toMatchObject({
      other: 1,
      yLabel: ["signal", null],
      yRange: [
        [-90, -40],
        [0, 5],
        [null, null],
        [20, 26],
      ],
    });
    const noPing = kept(removeFieldFromSpec(styled, "y", 1));
    expect(axesOf(noPing)).toEqual([0, 2, 1]);
  });

  it("an axis without fields forgets its label and range, the left one of an empty view not", () => {
    const one: ViewSpec = {
      ...specOf("timeseries", { y: [enc("link.bps"), enc("ping.ms")] }),
      style: {
        axes: { "ping.ms": 1 },
        yLabel: ["rate", "ping"],
        yRange: [
          [0, 9],
          [0, 5],
        ],
      },
    };
    const noPing = kept(removeFieldFromSpec(one, "y", 1));
    expect(noPing.style).toMatchObject({ yLabel: ["rate", null] });
    const none = kept(removeFieldFromSpec(noPing, "y", 0));
    expect(none.style).toMatchObject({
      yLabel: ["rate", null],
      yRange: [
        [0, 9],
        [null, null],
      ],
    });
  });

  it("leaves a spec without gaps as it is", () => {
    for (const spec of [
      styled,
      emptyViewSpec("timeseries"),
      // every field on the right, as 0.1 could save it
      { ...specOf("timeseries", { y: [enc("link.bps")] }), style: { axes: { "link.bps": 1 } } },
    ]) {
      expect(keepAxesValid(spec)).toBe(spec);
    }
  });
});

describe("moving a field", () => {
  it("offers an outer axis only when the inner one keeps a field", () => {
    const two = added("link.bps", "ping.ms");
    expect(axisChoices(two, "ping.ms")).toEqual([0, 1, 2]);
    expect(axisChoices(two, "link.bps")).toEqual([0, 1, 3]);
    expect(axisChoices(added("link.bps"), "link.bps")).toEqual([0, 1]);
    const same = added("link.bps", "link.rx", "ping.ms");
    expect(axisChoices(same, "link.rx")).toEqual([0, 1, 2, 3]);
  });

  it("moves the field and closes the gap it leaves", () => {
    const three = added("link.bps", "ping.ms", "radio.dbm");
    const moved = moveToAxis(three, "link.bps", 1);
    expect(axesOf(moved)).toEqual([1, 1, 0]);
    expect(usedAxes(moved)).toEqual([0, 1]);
  });
});

describe("label and range of a moved field", () => {
  const one: ViewSpec = {
    ...specOf("timeseries", { y: [enc("link.bps"), enc("ping.ms")] }),
    style: {
      axes: { "ping.ms": 1 },
      yLabel: ["rate", null],
      yRange: [
        [0, 50],
        [20, 30],
      ],
    },
  };

  it("go with a field that is alone on its axis to a free one, and back", () => {
    const alone = kept(removeFieldFromSpec(one, "y", 1));
    const right = moveToAxis(alone, "link.bps", 1);
    expect(right.style).toEqual({
      axes: { "link.bps": 1 },
      yLabel: [null, "rate"],
      yRange: [
        [null, null],
        [0, 50],
      ],
    });
    expect(moveToAxis(right, "link.bps", 0).style).toMatchObject({
      yLabel: ["rate", null],
      yRange: [
        [0, 50],
        [null, null],
      ],
    });
    // over an outer axis two fields change places with everything that is theirs
    const outer = moveToAxis(one, "link.bps", 3);
    const swapped = moveToAxis(outer, "ping.ms", 0);
    expect(axesOf(swapped)).toEqual([1, 0]);
    expect(swapped.style).toMatchObject({
      yLabel: [null, "rate"],
      yRange: [
        [20, 30],
        [0, 50],
      ],
    });
  });

  it("stay with the axis when other fields are on it", () => {
    const joined = moveToAxis(one, "link.bps", 1);
    expect(joined.style).toMatchObject({
      yLabel: [null, null],
      yRange: [
        [null, null],
        [20, 30],
      ],
    });
  });
});

describe("the style of a saved view", () => {
  it("reads two entries as before and up to four", () => {
    const none: [null, null] = [null, null];
    expect(readStyle({ yLabel: ["a", null], yRange: [[1, 2], none] })).toEqual({
      yLabel: ["a", null],
      yRange: [[1, 2], none],
    });
    expect(readStyle({ yLabel: ["a", null, "c", "d"] }).yLabel).toEqual(["a", null, "c", "d"]);
    expect(readStyle({ yLabel: ["a"], yRange: [none, none, none, none, none] })).toEqual({});
    expect(readStyle({ axes: { a: 3, b: 4, c: -1, d: 1.5, e: "1" } }).axes).toEqual({ a: 3 });
  });
});
