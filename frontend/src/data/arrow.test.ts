import { tableFromIPC } from "apache-arrow";
import { describe, expect, it } from "vitest";
import { arrowBytes, arrowTable, f64, i64, u32, u64, utf8 } from "../test/arrow";
import { S0 } from "../test/fixtures/schema";
import { numberColumn } from "./arrow";

describe("arrow", () => {
  it("converts Int64 to numbers and nulls to NaN", () => {
    const t = tableFromIPC(
      arrowBytes(
        arrowTable({
          t_ns: i64([S0, null, 5]),
          v: f64([1.5, null, -2]),
          n: u64([7, 8, null]),
          b: u32([1, null, 3]),
        }),
      ),
    );
    const tNs = numberColumn(t, "t_ns");
    expect(tNs).toBeInstanceOf(Float64Array);
    expect(Array.from(tNs)).toEqual([S0, NaN, 5]);
    expect(Array.from(numberColumn(t, "v"))).toEqual([1.5, NaN, -2]);
    expect(Array.from(numberColumn(t, "n"))).toEqual([7, 8, NaN]);
    expect(Array.from(numberColumn(t, "b"))).toEqual([1, NaN, 3]);
  });

  it("reads every batch of a table", () => {
    const one = arrowTable({ v: f64([1, 2]) });
    const two = arrowTable({ v: f64([3]) });
    const t = one.concat(two);
    expect(t.batches.length).toBe(2);
    expect(Array.from(numberColumn(t, "v"))).toEqual([1, 2, 3]);
  });

  it("throws for a missing column", () => {
    expect(() => numberColumn(arrowTable({ s: utf8(["a"]) }), "v")).toThrow(/v/);
  });
});
