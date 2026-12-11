import { describe, expect, it } from "vitest";
import { AUTONOMY_STATE_LABELS, fieldInfo } from "../../test/fixtures/schema";
import { formatCell, formatFloat } from "./formatValue";

const float = fieldInfo("t.x", "float");
const state = fieldInfo("t.state", "enum", { enum_labels: AUTONOMY_STATE_LABELS });

describe("formatValue", () => {
  it("writes floats with 6 decimals for v1 to v3", () => {
    expect(formatCell(42, float, "rdm-yaml-v1")).toBe("42.000000");
    expect(formatCell(-0.5, float, "rdm-yaml-v2")).toBe("-0.500000");
    expect(formatCell(42, float, "rdm-yaml-v3")).toBe("42.000000");
  });

  it("writes floats in shortest form for other formats", () => {
    expect(formatCell(42, float, "rdm-yaml-v4")).toBe("42.0");
    expect(formatCell(0.1, float, "rdm-yaml-v4")).toBe("0.1");
    expect(formatFloat(1e-7, "rdm-yaml-v4")).toBe("1e-7");
  });

  it("writes enums as label and number", () => {
    expect(formatCell(2, state, "rdm-yaml-v3")).toBe("HALT (2)");
    expect(formatCell(9, state, "rdm-yaml-v3")).toBe("9");
  });

  it("writes Int64 enums (bigint cells, as the server sends them) as label and number", () => {
    expect(formatCell(BigInt(2), state, "rdm-yaml-v3")).toBe("HALT (2)");
    expect(formatCell(BigInt(9), state, "rdm-yaml-v3")).toBe("9");
    expect(formatCell(BigInt(-1), fieldInfo("t.n", "int"), "rdm-yaml-v3")).toBe("-1");
    expect(formatCell(BigInt("18446744073709551615"), fieldInfo("t.n", "uint"), "x")).toBe(
      "18446744073709551615",
    );
  });

  it("writes integers, bools, text and nulls", () => {
    expect(formatCell(BigInt(12), fieldInfo("t.n", "uint"), "rdm-yaml-v3")).toBe("12");
    expect(formatCell(true, fieldInfo("t.b", "bool"), "rdm-yaml-v3")).toBe("true");
    expect(formatCell("map", fieldInfo("t.s", "text"), "rdm-yaml-v3")).toBe("map");
    expect(formatCell(null, float, "rdm-yaml-v3")).toBe("");
  });

  it("writes lists cut after 8 elements", () => {
    const list = fieldInfo("t.l", "float_list");
    expect(formatCell([1, 2, 3], fieldInfo("t.l", "int_list"), "rdm-yaml-v3")).toBe("[1, 2, 3]");
    expect(formatCell([1.5], list, "rdm-yaml-v3")).toBe("[1.500000]");
    expect(formatCell([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], fieldInfo("t.l", "int_list"), "x")).toBe(
      "[0, 1, 2, 3, 4, 5, 6, 7, ...]",
    );
    expect(formatCell(["a", "b"], fieldInfo("t.l", "text_list"), "x")).toBe('["a", "b"]');
    expect(formatCell([], list, "x")).toBe("[]");
  });
});
