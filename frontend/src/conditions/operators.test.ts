import { describe, expect, it } from "vitest";
import type { CondOp } from "../model/generated/CondOp";
import type { Condition } from "../model/generated/Condition";
import { makeSchemaContext } from "../model/schemaContext";
import { fieldInfo, testSchema } from "../test/fixtures/schema";
import { acceptedOperators, conditionProblem, markSecondsOk, operatorsFor } from "./operators";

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
  const cond = (
    field: string,
    op: CondOp,
    value: unknown,
    min: number | null = null,
  ): Condition => ({
    id: "c",
    expr: { type: "compare", field, op, value: value as never },
    min_duration_s: min,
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
    expect(conditionProblem(cond("autonomy_manager_state.state", "!=", 2), ctx)).toBeNull();
    expect(conditionProblem(cond("vesc1_current.data", ">", 40), ctx)).toBeNull();
    expect(conditionProblem(cond("@time", ">=", 30), ctx)).toBeNull();
  });

  it("accepts every operator the server takes, also those the form does not offer", () => {
    // conditions.rs: in for every non list field, comparisons on enum and text, @time without changed
    expect(conditionProblem(cond("vesc1_current.data", "in", [1, 2]), ctx)).toBeNull();
    expect(conditionProblem(cond("autonomy_manager_state.state", ">=", "HALT"), ctx)).toBeNull();
    const name = "rover_can_driver_devices_status.data[].device_name";
    expect(conditionProblem(cond(name, "<", "m"), ctx)).toBeNull();
    for (const op of ["==", "!=", "<", "<=", ">", ">="] as const) {
      expect(conditionProblem(cond("@time", op, 30), ctx), op).toBeNull();
    }
    expect(conditionProblem(cond("@time", "in", [30, 40]), ctx)).toBeNull();
  });

  it("rejects what the server rejects", () => {
    expect(conditionProblem(cond("@time", "changed", null), ctx)).toBe("bad_value");
    // values of the wrong type
    expect(conditionProblem(cond("vesc1_current.data", ">", "40"), ctx)).toBe("bad_value");
    expect(conditionProblem(cond("vesc1_current.data", "in", 40), ctx)).toBe("bad_value");
    expect(conditionProblem(cond("vesc1_current.data", "==", null), ctx)).toBe("bad_value");
    expect(conditionProblem(cond("autonomy_manager_state.state", "==", 1.5), ctx)).toBe(
      "bad_value",
    );
    expect(conditionProblem(cond("@time", ">=", "30"), ctx)).toBe("bad_value");
    // changed takes null or a mark of at least 1 ns
    expect(conditionProblem(cond("errors_counter.data", "changed", null), ctx)).toBeNull();
    expect(conditionProblem(cond("errors_counter.data", "changed", 0.5), ctx)).toBeNull();
    expect(conditionProblem(cond("errors_counter.data", "changed", 0), ctx)).toBe("bad_value");
    expect(conditionProblem(cond("errors_counter.data", "changed", 1e-12), ctx)).toBe("bad_value");
    // a negative minimum duration
    expect(conditionProblem(cond("vesc1_current.data", ">", 40, -1), ctx)).toBe("bad_value");
  });
});

describe("acceptedOperators", () => {
  it("follows conditions.rs", () => {
    expect(acceptedOperators(fieldInfo("a.ok", "bool"))).toEqual(["==", "!=", "in", "changed"]);
    expect(acceptedOperators(fieldInfo("a.xs", "int_list"))).toEqual([]);
    expect(acceptedOperators(null)).not.toContain("changed");
    expect(acceptedOperators(fieldInfo("a.x", "float"))).toHaveLength(8);
  });
});

describe("markSecondsOk", () => {
  it("needs a mark of at least 1 ns after rounding", () => {
    expect(markSecondsOk(1)).toBe(true);
    expect(markSecondsOk(5e-10)).toBe(true);
    expect(markSecondsOk(4e-10)).toBe(false);
    expect(markSecondsOk(0)).toBe(false);
    expect(markSecondsOk(-1)).toBe(false);
    expect(markSecondsOk(Infinity)).toBe(false);
  });
});
