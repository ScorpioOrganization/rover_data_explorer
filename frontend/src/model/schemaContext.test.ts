import { describe, expect, it } from "vitest";
import { S0, at, testSchema } from "../test/fixtures/schema";
import { makeSchemaContext } from "./schemaContext";

describe("schemaContext", () => {
  const ctx = makeSchemaContext(testSchema);

  it("finds topics and fields of main and child tables", () => {
    expect(ctx.topic("vesc1_current")?.count).toBe(1200);
    expect(ctx.topic("nope")).toBeUndefined();
    expect(ctx.field("vesc1_current.data")?.unit).toBe("A");
    expect(ctx.field("rover_can_driver_devices_status.data[].restart_counter")?.role).toBe(
      "counter",
    );
    expect(ctx.field("@time")).toBeUndefined();
    expect(ctx.field("vesc1_current.nope")).toBeUndefined();
  });

  it("holdS is hold_s for periodic topics and null for on change", () => {
    expect(ctx.holdS("vesc1_current")).toBe(1.25);
    expect(ctx.holdS("vesc1_temperature")).toBe(25);
    // on change: hold_s holds (end - first) / 1e9, which must not be read as a hold
    expect(ctx.topic("autonomy_manager_state")?.timing.hold_s).toBeGreaterThan(0);
    expect(ctx.holdS("autonomy_manager_state")).toBeNull();
    expect(ctx.holdS("nope")).toBeNull();
  });

  it("carries the session bounds", () => {
    expect(ctx.startNs).toBe(S0);
    expect(ctx.endNs).toBe(at(600));
    expect(ctx.schema).toBe(testSchema);
  });
});
