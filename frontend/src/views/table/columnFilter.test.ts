import { describe, expect, it } from "vitest";
import { AUTONOMY_STATE_LABELS } from "../../test/fixtures/schema";
import { parseColumnFilter } from "./columnFilter";

/** The predicate of `text`; fails the test on an error. */
function pred(...args: Parameters<typeof parseColumnFilter>): (v: unknown) => boolean {
  const p = parseColumnFilter(...args);
  if (typeof p !== "function") throw new Error(`unexpected error ${p.error}`);
  return p;
}

describe("columnFilter", () => {
  it("parses <-80 for floats", () => {
    const p = pred("<-80", "float");
    expect(p(-81)).toBe(true);
    expect(p(-80)).toBe(false);
    expect(p(null)).toBe(false);
    expect(pred("<=3", "int")(3)).toBe(true);
    expect(pred(">0.5", "float")(0.5)).toBe(false);
    expect(pred(">=10", "uint")(BigInt(10))).toBe(true);
    expect(pred("=2", "int")(2)).toBe(true);
    expect(pred("!=0", "int")(0)).toBe(false);
    expect(pred("!=0", "int")(BigInt(-1))).toBe(true);
    expect(pred(" 7 ", "int")(7)).toBe(true);
  });

  it("parses ranges", () => {
    const p = pred("1..5", "int");
    expect(p(1)).toBe(true);
    expect(p(5)).toBe(true);
    expect(p(6)).toBe(false);
    expect(p(0)).toBe(false);
    expect(pred("-2.5..-1", "float")(-2)).toBe(true);
  });

  it("matches enum labels and numbers", () => {
    expect(pred("halt", "enum", AUTONOMY_STATE_LABELS)(2)).toBe(true);
    expect(pred("HALT", "enum", AUTONOMY_STATE_LABELS)(1)).toBe(false);
    expect(pred("2", "enum", AUTONOMY_STATE_LABELS)(2)).toBe(true);
    expect(pred("!=idle", "enum", AUTONOMY_STATE_LABELS)(0)).toBe(false);
    expect(pred(">=2", "enum", AUTONOMY_STATE_LABELS)(3)).toBe(true);
    expect("error" in (parseColumnFilter("PARKED", "enum", AUTONOMY_STATE_LABELS) as object)).toBe(
      true,
    );
  });

  it("does substring match on text", () => {
    const p = pred("Vesc", "text");
    expect(p("left_vesc1")).toBe(true);
    expect(p("motor")).toBe(false);
    expect(p(null)).toBe(false);
    // the comparison operators are text on a text column
    expect(pred("<a", "text")("x<a")).toBe(true);
  });

  it("matches true and false on bool columns", () => {
    expect(pred("true", "bool")(true)).toBe(true);
    expect(pred("False", "bool")(true)).toBe(false);
    expect("error" in (parseColumnFilter("yes", "bool") as object)).toBe(true);
  });

  it("keeps every row for an empty filter", () => {
    expect(pred("  ", "float")(null)).toBe(true);
    expect(pred("", "text")("x")).toBe(true);
  });

  it("matches any element of a list", () => {
    expect(pred(">2", "float_list")([1, 3])).toBe(true);
    expect(pred(">5", "int_list")([1, 3])).toBe(false);
    expect(pred("left", "text_list")(["front_left", "rear"])).toBe(true);
  });

  it("reports an error for <abc on numbers", () => {
    const r = parseColumnFilter("<abc", "float");
    expect(typeof r).toBe("object");
    expect((r as { error: string }).error).toBe("table.filter.notNumber");
    expect("error" in (parseColumnFilter("1..x", "int") as object)).toBe(true);
  });
});
