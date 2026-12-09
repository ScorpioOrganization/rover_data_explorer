import { describe, expect, it } from "vitest";
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { testSchema } from "../../test/fixtures/schema";
import { tableType } from "./index";
import { dataColumns } from "./style";

const ctx = makeSchemaContext(testSchema);

function spec(y: string[], x: string | null = null, kind: ViewSpec["kind"] = "table"): ViewSpec {
  let s = emptyViewSpec(kind);
  if (x) s = addFieldToSpec(s, x, "x");
  for (const f of y) s = addFieldToSpec(s, f, "y");
  return s;
}
const enc = (y: string[], x: string | null = null): Encodings => spec(y, x).encodings;
const shelf = (id: string) => tableType.shelves.find((s) => s.id === id);

describe("tableType", () => {
  it("marks fields of one topic as a table", () => {
    const mark = tableType.marks[0]!;
    expect(tableType.kind).toBe("table");
    expect(tableType.marks.map((m) => m.id)).toEqual(["table"]);
    expect(tableType.shelves.map((s) => s.id)).toEqual(["y", "filter"]);
    expect(
      mark.accepts(enc(["robot_pose.pose.position.x", "robot_pose.pose.position.y"]), ctx),
    ).toBe(true);
    // text, lists and child table fields are columns too; Time on X does not matter
    expect(mark.accepts(enc(["joint_states.name", "joint_states.position"], "@time"), ctx)).toBe(
      true,
    );
    expect(mark.accepts(enc(["rover_can_driver_devices_status.data[].device_name"]), ctx)).toBe(
      true,
    );
    expect(mark.accepts(enc(["robot_pose.pose.position.x", "vesc1_current.data"]), ctx)).toBe(
      false,
    );
    expect(mark.accepts(enc([]), ctx)).toBe(false);
    expect(tableType.accepts(enc(["vesc1_current.data"]), ctx)).toBe(true);
  });

  it("the Y shelf refuses a second topic and Time", () => {
    const y = shelf("y");
    const one = spec(["robot_pose.pose.position.x"]);
    expect(y?.multiple).toBe(true);
    expect(y?.accepts("robot_pose.pose.position.y", ctx, one)).toBe(true);
    expect(y?.accepts("joint_states.position", ctx, spec([]))).toBe(true);
    expect(y?.accepts("vesc1_current.data", ctx, one)).toBe("table.oneTopic");
    expect(y?.accepts("@time", ctx, one)).toBe("table.refuse.time");
    expect(y?.accepts("a.b[].c[].d", ctx, spec([]))).toBe("table.refuse.secondLevel");
    expect(shelf("filter")?.accepts("vesc1_current.data", ctx, one)).toBe(true);
  });

  it("apply keeps the fields of the first topic as columns", () => {
    let from = spec(["robot_pose.pose.position.x", "vesc1_current.data"], "@time", "timeseries");
    from = addFieldToSpec(from, "robot_pose.pose.position.z", "tooltip");
    from = { ...from, style: { hidden: ["x"] } };
    const y0 = from.encodings.y[0]!;
    from.encodings.y[0] = { ...y0, use_stamp: true, time_format: "clock", aggregate: "mean" };
    const to = tableType.marks[0]!.apply(from, ctx);
    expect(to.kind).toBe("table");
    expect(to.encodings.x).toBeNull();
    expect(to.encodings.tooltip).toEqual([]);
    expect(to.encodings.y.map((e) => e.field)).toEqual([
      "robot_pose.pose.position.x",
      "robot_pose.pose.position.z",
    ]);
    // a table column has no aggregation, stamp switch or time format: canonical encodings
    expect(to.encodings.y[0]).toEqual({
      field: "robot_pose.pose.position.x",
      aggregate: null,
      bin: null,
      time_format: null,
      use_stamp: false,
    });
    expect(to.align).toBeNull();
    expect(to.style).toEqual({});
    expect(tableType.exporters.map((e) => e.id)).toEqual(["csv", "json"]);
  });

  it("names data columns as the server does", () => {
    const s = spec(["joint_states.position[1]", "joint_states.name"]);
    expect(dataColumns(s, ctx).map((c) => c.name)).toEqual(["position[1]", "name"]);
    expect(dataColumns(s, ctx)[0]?.field.ty).toBe("float");
    const child = spec(["rover_can_driver_devices_status.data[].restart_counter"]);
    expect(dataColumns(child, ctx).map((c) => c.name)).toEqual(["restart_counter"]);
    // without Y fields: every main field of the align base
    const base = {
      ...spec([]),
      align: { base: "robot_pose", method: "previous" as const, tolerance_s: null },
    };
    expect(dataColumns(base, ctx).map((c) => c.name)).toEqual([
      "pose.position.x",
      "pose.position.y",
      "pose.position.z",
    ]);
  });

  it("reads receive times only", () => {
    // the builder offers no header stamp switch on a table (R-M2-35)
    expect(tableType.ignoresStamp).toBe(true);
  });
});
