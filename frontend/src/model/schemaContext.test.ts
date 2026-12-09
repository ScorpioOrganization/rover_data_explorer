import { describe, expect, it } from "vitest";
import { S0, at, fieldInfo, testSchema } from "../test/fixtures/schema";
import { listElementRef, makeSchemaContext } from "./schemaContext";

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

  it("resolves a list element x[i] to the element type of the list", () => {
    expect(ctx.field("joint_states.position")?.ty).toBe("float_list");
    expect(ctx.field("joint_states.position[0]")).toMatchObject({
      field: "joint_states.position[0]",
      column: "position",
      ty: "float",
      unit: "rad",
    });
    expect(ctx.field("joint_states.velocity[12]")?.ty).toBe("float");
    expect(ctx.field("joint_states.name[1]")?.ty).toBe("text");
    // only a list has elements, and only one index at the end
    expect(ctx.field("vesc1_current.data[0]")).toBeUndefined();
    expect(ctx.field("joint_states.position[]")).toBeUndefined();
    expect(ctx.field("joint_states.position[0][1]")).toBeUndefined();
    expect(ctx.field("joint_states.nope[0]")).toBeUndefined();
    const ints = makeSchemaContext({
      ...testSchema,
      topics: [
        { ...testSchema.topics[0]!, entry: "flags", fields: [fieldInfo("flags.data", "int_list")] },
      ],
    });
    expect(ints.field("flags.data[3]")?.ty).toBe("int");
  });

  it("listElementRef makes a list of numbers its first element", () => {
    expect(listElementRef("joint_states.position", ctx)).toBe("joint_states.position[0]");
    expect(listElementRef("joint_states.velocity", ctx)).toBe("joint_states.velocity[0]");
    // texts, single values, elements, Time and unknown fields stay as they are
    expect(listElementRef("joint_states.name", ctx)).toBe("joint_states.name");
    expect(listElementRef("vesc1_current.data", ctx)).toBe("vesc1_current.data");
    expect(listElementRef("joint_states.position[2]", ctx)).toBe("joint_states.position[2]");
    expect(listElementRef("@time", ctx)).toBe("@time");
    expect(listElementRef("nope.data", ctx)).toBe("nope.data");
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
