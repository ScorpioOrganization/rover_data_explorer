import { renderHook } from "@testing-library/react";
import type { Table } from "apache-arrow";
import { describe, expect, it } from "vitest";
import { makeTable } from "../common2d";
import { useAsOf } from "./useAsOf";

const [first, second] = [makeTable({ a: [1] }), makeTable({ a: [2] })];

describe("useAsOf", () => {
  const start = (table: Table | null, loading: boolean, value: string) =>
    renderHook(
      (p: { table: Table | null; loading: boolean; value: string }) =>
        useAsOf(p.table, p.loading, p.value),
      { initialProps: { table, loading, value } },
    );

  it("keeps the value of the result on screen while the next one loads", () => {
    const { result, rerender } = start(first, false, "a");
    rerender({ table: first, loading: true, value: "b" });
    expect(result.current).toBe("a");
    rerender({ table: second, loading: false, value: "b" });
    expect(result.current).toBe("b");
  });

  it("takes the new value with a result from the cache that is loaded again", () => {
    const { result, rerender } = start(first, false, "a");
    rerender({ table: second, loading: true, value: "b" });
    expect(result.current).toBe("b");
    rerender({ table: second, loading: true, value: "c" });
    expect(result.current).toBe("b");
  });

  it("follows a value that needs no new result, and the first result", () => {
    const { result, rerender } = start(null, true, "a");
    rerender({ table: null, loading: true, value: "b" });
    expect(result.current).toBe("b");
    rerender({ table: first, loading: false, value: "b" });
    rerender({ table: first, loading: false, value: "c" });
    expect(result.current).toBe("c");
  });
});
