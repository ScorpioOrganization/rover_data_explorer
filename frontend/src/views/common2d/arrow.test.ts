import { describe, expect, it } from "vitest";
import { Int64 } from "apache-arrow";
import { numCol, strCol, tableMeta } from "./arrow";
import { makeTable } from "./testTables";

describe("numCol", () => {
  it("reads Float64 and keeps null as null", () => {
    const t = makeTable({ v: [1.5, null, -2] });
    expect(numCol(t, "v")).toEqual([1.5, null, -2]);
  });

  it("converts Int64 (bigint, as the server sends it) to numbers", () => {
    const t = makeTable({ t_ns: [1_700_000_000_000_000_000n, null, 5n] });
    expect(t.getChild("t_ns")?.type).toBeInstanceOf(Int64);
    expect(typeof t.getChild("t_ns")?.get(0)).toBe("bigint");
    expect(numCol(t, "t_ns")).toEqual([1_700_000_000_000_000_000, null, 5]);
  });

  it("throws for a missing column", () => {
    expect(() => numCol(makeTable({ v: [1] }), "w")).toThrow(/w/);
  });

  it("reads every batch of a table", () => {
    const t = makeTable({ v: [1, 2] }).concat(makeTable({ v: [3] }));
    expect(t.batches.length).toBe(2);
    expect(numCol(t, "v")).toEqual([1, 2, 3]);
  });
});

describe("strCol", () => {
  it("reads Utf8 and keeps null as null", () => {
    expect(strCol(makeTable({ s: ["a", null, "b"] }), "s")).toEqual(["a", null, "b"]);
  });

  it("throws for a missing column", () => {
    expect(() => strCol(makeTable({ s: ["a"] }), "x")).toThrow(/x/);
  });
});

describe("tableMeta", () => {
  it("reads schema metadata", () => {
    const t = makeTable({ v: [1] }, { "rde.bin_x": "2", "rde.kind": "map2d" });
    expect(tableMeta(t, "rde.bin_x")).toBe("2");
    expect(tableMeta(t, "rde.missing")).toBeUndefined();
  });
});
