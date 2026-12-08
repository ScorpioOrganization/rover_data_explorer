import { describe, expect, it } from "vitest";
import type { Condition } from "../model/generated/Condition";
import { makeSchemaContext } from "../model/schemaContext";
import { fieldInfo, testSchema } from "../test/fixtures/schema";
import { buildCondition, initialDraft, type Draft } from "./draft";

// the test schema plus a bool field
const ctx = makeSchemaContext({
  ...testSchema,
  topics: [
    ...testSchema.topics,
    { ...testSchema.topics[0]!, entry: "estop", fields: [fieldInfo("estop.engaged", "bool")] },
  ],
});
const keep = { id: "c1", enabled: true };

function draft(patch: Partial<Draft>): Draft {
  return {
    field: "errors_counter.data",
    op: "changed",
    choice: "",
    labels: [],
    text: "",
    lines: "",
    mark: "1",
    minDuration: "",
    mode: "highlight",
    ...patch,
  };
}

function valueOf(d: Draft): unknown {
  const r = buildCondition(d, ctx, keep);
  if ("error" in r) throw new Error(`unexpected ${r.error.key}`);
  return r.condition.expr.type === "compare" ? r.condition.expr.value : undefined;
}

function errorOf(d: Draft) {
  const r = buildCondition(d, ctx, keep);
  if (!("error" in r)) throw new Error("expected an error");
  return r.error;
}

describe("buildCondition", () => {
  it("validates the changed mark like the server", () => {
    expect(valueOf(draft({ mark: "1" }))).toBe(1);
    expect(valueOf(draft({ mark: "0.25" }))).toBe(0.25);
    // empty: null, which the server reads as 1 s
    expect(valueOf(draft({ mark: "" }))).toBeNull();
    for (const mark of ["0", "-1", "abc", "1e-12"]) {
      expect(errorOf(draft({ mark })), mark).toEqual({
        key: "conditions.form.notPositive",
        target: "value",
      });
    }
  });

  it("builds bool, text and text in values", () => {
    expect(valueOf(draft({ field: "estop.engaged", op: "==", choice: "false" }))).toBe(false);
    expect(valueOf(draft({ field: "estop.engaged", op: "!=", choice: "true" }))).toBe(true);
    const name = "rover_can_driver_devices_status.data[].device_name";
    expect(valueOf(draft({ field: name, op: "==", text: "vesc 1" }))).toBe("vesc 1");
    expect(valueOf(draft({ field: name, op: "in", lines: "vesc1\n\nvesc2\n" }))).toEqual([
      "vesc1",
      "vesc2",
    ]);
    expect(errorOf(draft({ field: name, op: "in", lines: "\n" })).key).toBe(
      "conditions.form.needLabel",
    );
  });

  it("checks the minimum duration", () => {
    const d = draft({ minDuration: "-1" });
    expect(errorOf(d)).toEqual({ key: "conditions.form.notNonNegative", target: "minDuration" });
    const r = buildCondition(draft({ minDuration: "2.5" }), ctx, keep);
    expect("condition" in r && r.condition.min_duration_s).toBe(2.5);
  });

  it("names a missing field and an unknown label instead of asking for a field", () => {
    expect(errorOf(draft({ field: null }))).toEqual({
      key: "conditions.form.needField",
      target: "field",
    });
    expect(errorOf(draft({ field: "gone.data", op: "==", text: "1" }))).toEqual({
      key: "errors.unknown_entry",
      target: "field",
    });
    expect(errorOf(draft({ field: "vesc1_current.gone", op: "==", text: "1" }))).toEqual({
      key: "errors.unknown_field",
      target: "field",
    });
    expect(
      errorOf(draft({ field: "autonomy_manager_state.state", op: "==", choice: "STOP" })),
    ).toEqual({ key: "errors.unknown_enum_label", target: "value" });
  });

  it("keeps id, enabled and mode", () => {
    const r = buildCondition(draft({ mode: "exclude" }), ctx, { id: "c9", enabled: false });
    expect("condition" in r && r.condition).toEqual({
      id: "c9",
      expr: { type: "compare", field: "errors_counter.data", op: "changed", value: 1 },
      min_duration_s: null,
      mode: "exclude",
      enabled: false,
    } satisfies Condition);
  });
});

describe("initialDraft", () => {
  const lookup = (ref: string) => ctx.field(ref);

  it("reads enum numbers as labels", () => {
    const d = initialDraft(
      { expr: { type: "compare", field: "autonomy_manager_state.state", op: "in", value: [2, 4] } },
      lookup,
    );
    expect(d.labels).toEqual(["HALT", "FINISH"]);
  });

  it("falls back to an offered operator when the condition uses another one", () => {
    const d = initialDraft(
      { expr: { type: "compare", field: "vesc1_current.data", op: "in", value: [1, 2] } },
      lookup,
    );
    expect(d.op).toBe("==");
    expect(d.text).toBe("");
  });

  it("keeps the field and operator of a field this session does not have", () => {
    const d = initialDraft(
      { expr: { type: "compare", field: "gone.data", op: ">", value: 3 } },
      lookup,
    );
    expect(d).toMatchObject({ field: "gone.data", op: ">", text: "3" });
  });
});
