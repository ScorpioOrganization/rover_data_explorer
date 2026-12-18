import { describe, expect, it } from "vitest";
import type { Encodings } from "../../model/generated/Encodings";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { testSchema } from "../../test/fixtures/schema";
import { timeSeriesType } from "./index";

const ctx = makeSchemaContext(testSchema);

function enc(y: string[], x: string | null = "@time"): Encodings {
  let spec = emptyViewSpec("timeseries");
  if (x) spec = addFieldToSpec(spec, x, "x");
  for (const f of y) spec = addFieldToSpec(spec, f, "y");
  return spec.encodings;
}

const shelf = (id: string) => timeSeriesType.shelves.find((s) => s.id === id);

describe("timeSeriesType", () => {
  it("accepts numeric y with time x and refuses text y", () => {
    const line = timeSeriesType.marks.find((m) => m.id === "line");
    expect(timeSeriesType.kind).toBe("timeseries");
    expect(timeSeriesType.marks.map((m) => m.id)).toEqual(["line"]);
    expect(line?.accepts(enc(["vesc1_current.data"]), ctx)).toBe(true);
    expect(line?.accepts(enc(["vesc1_current.data"], null), ctx)).toBe(true);
    // enum and counter fields are numbers too
    expect(line?.accepts(enc(["autonomy_manager_state.state", "errors_counter.data"]), ctx)).toBe(
      true,
    );
    expect(line?.accepts(enc(["rover_can_driver_devices_status.data[].device_name"]), ctx)).toBe(
      false,
    );
    expect(line?.accepts(enc([]), ctx)).toBe(false);
    expect(line?.accepts(enc(["vesc1_current.data"], "vesc1_temperature.data"), ctx)).toBe(false);
    expect(timeSeriesType.accepts(enc(["vesc1_current.data"]), ctx)).toBe(true);

    const y = shelf("y");
    const spec = emptyViewSpec("timeseries");
    expect(y?.multiple).toBe(true);
    expect(y?.accepts("vesc1_current.data", ctx, spec)).toBe(true);
    expect(typeof y?.accepts("rover_can_driver_devices_status.data[].device_name", ctx, spec)).toBe(
      "string",
    );
    expect(typeof y?.accepts("@time", ctx, spec)).toBe("string");
  });

  it("x shelf accepts only Time", () => {
    const x = shelf("x");
    const spec = emptyViewSpec("timeseries");
    expect(timeSeriesType.shelves.map((s) => s.id)).toEqual([
      "x",
      "y",
      "split",
      "filter",
      "tooltip",
    ]);
    expect(x?.multiple).toBe(false);
    expect(x?.accepts("@time", ctx, spec)).toBe(true);
    expect(typeof x?.accepts("vesc1_current.data", ctx, spec)).toBe("string");
  });

  it("Tooltip shelf refuses Text fields", () => {
    const tooltip = shelf("tooltip");
    const spec = emptyViewSpec("timeseries");
    expect(tooltip?.accepts("vesc1_temperature.data", ctx, spec)).toBe(true);
    expect(tooltip?.accepts("rover_can_driver_devices_status.data[].device_name", ctx, spec)).toBe(
      "shelves.refuse.textTooltip",
    );
    expect(tooltip?.accepts("joint_states.position", ctx, spec)).toBe(
      "timeseries.refuse.notNumeric",
    );
  });

  it("apply keeps the fields that fit a line", () => {
    const line = timeSeriesType.marks[0];
    let from = emptyViewSpec("table");
    from = addFieldToSpec(from, "vesc1_current.data", "x");
    from = addFieldToSpec(from, "vesc1_temperature.data", "y");
    from = addFieldToSpec(from, "rover_can_driver_devices_status.data[].device_name", "y");
    from = { ...from, title: "kept", style: { columns: ["a"] } };
    const applied = line?.apply(from, ctx);
    expect(applied?.kind).toBe("timeseries");
    expect(applied?.id).toBe(from.id);
    expect(applied?.title).toBe("kept");
    expect(applied?.encodings.x).toBeNull();
    expect(applied?.encodings.y.map((e) => e.field)).toEqual(["vesc1_temperature.data"]);
    expect(applied?.style).toEqual({});
  });
});
