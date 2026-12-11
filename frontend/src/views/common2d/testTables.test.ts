import { Float64, Int64, Utf8 } from "apache-arrow";
import { describe, expect, it } from "vitest";
import { makeTable } from "./testTables";

describe("makeTable", () => {
  it("builds the types the server sends: Float64, Int64 for bigint, Utf8", () => {
    const t = makeTable({ f: [1, null], i: [1n, null], s: ["a", null] });
    expect(t.getChild("f")?.type).toBeInstanceOf(Float64);
    expect(t.getChild("i")?.type).toBeInstanceOf(Int64);
    expect(t.getChild("s")?.type).toBeInstanceOf(Utf8);
    expect(t.numRows).toBe(2);
  });

  it("types a column of only nulls as Float64", () => {
    expect(makeTable({ c: [null, null] }).getChild("c")?.type).toBeInstanceOf(Float64);
  });

  it("carries schema metadata", () => {
    expect(makeTable({ v: [1] }, { k: "v" }).schema.metadata.get("k")).toBe("v");
  });
});
