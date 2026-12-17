import { describe, expect, it } from "vitest";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { onBinsOf } from "./binSize";
import { makeTable } from "./testTables";

const CURRENT = "vesc1_current.data";
const STATE = "autonomy_manager_state.state";
const result = (binX: string, binY = "") => makeTable({}, { "rde.bin_x": binX, "rde.bin_y": binY });
const specOf = (kind: "bar" | "scatter", x: string, y: string) =>
  addFieldToSpec(addFieldToSpec(emptyViewSpec(kind), x, "x"), y, "y");

describe("onBinsOf", () => {
  it("sets the widths the server used on the axes of a binned view", () => {
    const spec = specOf("scatter", "@time", CURRENT);
    spec.encodings.x!.bin = { time_ns: 1e9 };
    const on = onBinsOf(spec, result("4000000000", "0.5"));
    expect(on?.encodings.x?.bin).toEqual({ time_ns: 4e9 });
    expect(on?.encodings.y[0]?.bin).toEqual({ width: 0.5 });
  });

  it("a bar has bins on X only, and none for categories", () => {
    const bar = onBinsOf(specOf("bar", CURRENT, STATE), result("2"));
    expect(bar?.encodings.x?.bin).toEqual({ width: 2 });
    expect(bar?.encodings.y[0]?.bin).toBeNull();
    const state = specOf("bar", STATE, CURRENT);
    expect(onBinsOf(state, result(""))).toEqual(state);
  });

  it("waits for the result of a binned view, and leaves points alone", () => {
    expect(onBinsOf(specOf("bar", "@time", CURRENT), null)).toBeNull();
    const points = specOf("scatter", CURRENT, STATE);
    expect(onBinsOf(points, null)).toBe(points);
  });
});
