import { describe, expect, it } from "vitest";
import type { CondOp } from "../model/generated/CondOp";
import type { Condition } from "../model/generated/Condition";
import { makeSchemaContext } from "../model/schemaContext";
import { fieldInfo, testSchema } from "../test/fixtures/schema";
import { conditionProblem, operatorsFor } from "./operators";

const enumField = fieldInfo("a.state", "enum", { enum_labels: [[0, "IDLE"]] });

describe("operators", () => {
  it("offers in for enums and text only", () => {
    expect(operatorsFor(enumField)).toEqual(["==", "!=", "in", "changed"]);
    expect(operatorsFor(fieldInfo("a.name", "text"))).toEqual(["==", "!=", "in", "changed"]);
    for (const ty of ["float", "int", "uint", "bool"] as const) {
      expect(operatorsFor(fieldInfo("a.x", ty))).not.toContain("in");
    }
    expect(operatorsFor(null)).not.toContain("in");
  });

  it("offers < and > for numbers", () => {
    for (const ty of ["float", "int", "uint"] as const) {
      expect(operatorsFor(fieldInfo("a.x", ty))).toEqual([
        "==",
        "!=",
        "<",
        "<=",
        ">",
        ">=",
        "changed",
      ]);
    }
    expect(operatorsFor(fieldInfo("a.ok", "bool"))).toEqual(["==", "!=", "changed"]);
    expect(operatorsFor(enumField)).not.toContain("<");
  });

  it("offers >= and < for Time and nothing for lists", () => {
    expect(operatorsFor(null)).toEqual([">=", "<"]);
    expect(operatorsFor(fieldInfo("a.xs", "float_list"))).toEqual([]);
  });
});

describe("conditionProblem", () => {
  const ctx = makeSchemaContext(testSchema);
  const cond = (field: string, op: CondOp, value: unknown): Condition => ({
    id: "c",
    expr: { type: "compare", field, op, value: value as never },
    min_duration_s: null,
    mode: "highlight",
    enabled: true,
  });

  it("finds unknown topics, fields and enum labels", () => {
    expect(conditionProblem(cond("nope.data", "==", 1), ctx)).toBe("unknown_entry");
    expect(conditionProblem(cond("vesc1_current.nope", "==", 1), ctx)).toBe("unknown_field");
    expect(conditionProblem(cond("autonomy_manager_state.state", "==", "STOP"), ctx)).toBe(
      "unknown_enum_label",
    );
    expect(
      conditionProblem(cond("autonomy_manager_state.state", "in", ["HALT", "STOP"]), ctx),
    ).toBe("unknown_enum_label");
  });

  it("accepts valid conditions and Time", () => {
    expect(conditionProblem(cond("autonomy_manager_state.state", "==", "HALT"), ctx)).toBeNull();
    expect(conditionProblem(cond("vesc1_current.data", ">", 40), ctx)).toBeNull();
    expect(conditionProblem(cond("@time", ">=", 30), ctx)).toBeNull();
  });

  it("rejects an operator the field does not take", () => {
    expect(conditionProblem(cond("vesc1_current.data", "in", [1]), ctx)).toBe("bad_value");
  });
});
