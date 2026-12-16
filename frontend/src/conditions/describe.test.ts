import { describe, expect, it } from "vitest";
import type { CondExpr } from "../model/generated/CondExpr";
import type { Condition } from "../model/generated/Condition";
import { makeSchemaContext } from "../model/schemaContext";
import { testSchema } from "../test/fixtures/schema";
import { describeCondition } from "./describe";

const ctx = makeSchemaContext(testSchema);

function cond(expr: CondExpr, min_duration_s: number | null = null): Condition {
  return { id: "c", expr, min_duration_s, mode: "highlight", enabled: true };
}

describe("describe", () => {
  it("writes enum values by label and adds the minimum duration", () => {
    const c = cond(
      { type: "compare", field: "autonomy_manager_state.state", op: "==", value: "HALT" },
      5,
    );
    expect(describeCondition(c, ctx)).toBe("autonomy_manager_state.state == HALT for at least 5 s");
    // a number of an enum field is shown by its label
    const n = cond({ type: "compare", field: "autonomy_manager_state.state", op: "!=", value: 2 });
    expect(describeCondition(n, ctx)).toBe("autonomy_manager_state.state != HALT");
    const several = cond({
      type: "compare",
      field: "autonomy_manager_state.state",
      op: "in",
      value: ["HALT", "FINISH"],
    });
    expect(describeCondition(several, ctx)).toBe("autonomy_manager_state.state in HALT, FINISH");
  });

  it("adds units to numbers", () => {
    const c = cond({ type: "compare", field: "vesc1_current.data", op: ">", value: 40 });
    expect(describeCondition(c, ctx)).toBe("vesc1_current.data > 40 A");
    const plain = cond({ type: "compare", field: "errors_counter.data", op: "<=", value: 2 });
    expect(describeCondition(plain, ctx)).toBe("errors_counter.data <= 2");
  });

  it("writes Time in seconds since the start and changed with its mark", () => {
    const time = cond({ type: "compare", field: "@time", op: ">=", value: 30 });
    expect(describeCondition(time, ctx)).toBe("Time >= 30 s");
    const changed = cond({
      type: "compare",
      field: "errors_counter.data",
      op: "changed",
      value: null,
    });
    expect(describeCondition(changed, ctx)).toBe("errors_counter.data changed (marks 1 s)");
    const longer = cond({ type: "compare", field: "errors_counter.data", op: "changed", value: 3 });
    expect(describeCondition(longer, ctx)).toBe("errors_counter.data changed (marks 3 s)");
  });

  it("quotes text values", () => {
    const c = cond({
      type: "compare",
      field: "rover_can_driver_devices_status.data[].device_name",
      op: "==",
      value: "vesc1",
    });
    expect(describeCondition(c, ctx)).toBe(
      'rover_can_driver_devices_status.data[].device_name == "vesc1"',
    );
  });

  it("names an area by its bounds", () => {
    const c = cond({
      type: "in_area",
      x: "robot_pose.pose.position.x",
      y: "robot_pose.pose.position.y",
      x0: -1.23456,
      x1: 10,
      y0: 0,
      y1: 4.5,
    });
    expect(describeCondition(c, ctx)).toBe("Rover inside area (x -1.23 to 10, y 0 to 4.5)");
  });
});
