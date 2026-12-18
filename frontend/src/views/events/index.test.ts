import { describe, expect, it } from "vitest";
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { eventsCtx as ctx } from "./fixtures";
import { eventsType } from "./index";

function enc(y: string[], x: string | null = null): Encodings {
  let spec = emptyViewSpec("events");
  if (x) spec = addFieldToSpec(spec, x, "x");
  for (const f of y) spec = addFieldToSpec(spec, f, "y");
  return spec.encodings;
}

const shelf = (id: string) => eventsType.shelves.find((s) => s.id === id);
const mark = eventsType.marks[0];

describe("eventsType", () => {
  it("accepts enum and bool fields and refuses floats", () => {
    expect(eventsType.kind).toBe("events");
    expect(eventsType.marks.map((m) => m.id)).toEqual(["events"]);
    expect(eventsType.shelves.map((s) => s.id)).toEqual(["y", "filter", "tooltip"]);
    // the Events result has receive times only (R-M2-35)
    expect(eventsType.ignoresStamp).toBe(true);
    expect(mark?.accepts(enc(["autonomy_manager_state.state", "estop.data"]), ctx)).toBe(true);
    // counters (int), texts and other topics' fields: any topics, each lane on its own times
    expect(
      mark?.accepts(enc(["errors_counter.data", "warnings_counter.data", "estop.data"]), ctx),
    ).toBe(true);
    expect(mark?.accepts(enc(["vesc1_current.data"]), ctx)).toBe(false);
    expect(mark?.accepts(enc(["autonomy_manager_state.state", "vesc1_current.data"]), ctx)).toBe(
      false,
    );
    expect(mark?.accepts(enc([]), ctx)).toBe(false);
    expect(mark?.accepts(enc(["estop.data"], "@time"), ctx)).toBe(true);
    expect(mark?.accepts(enc(["estop.data"], "vesc1_current.data"), ctx)).toBe(false);
    expect(eventsType.accepts(enc(["estop.data"]), ctx)).toBe(true);

    const y = shelf("y");
    const spec = emptyViewSpec("events");
    expect(y?.multiple).toBe(true);
    expect(y?.accepts("autonomy_manager_state.state", ctx, spec)).toBe(true);
    expect(y?.accepts("estop.data", ctx, spec)).toBe(true);
    expect(y?.accepts("errors_counter.data", ctx, spec)).toBe(true);
    expect(y?.accepts("nosuch_topic.data", ctx, spec)).toBe("events.refuse.unknown");
    expect(y?.accepts("vesc1_current.data", ctx, spec)).toBe("events.refuse.notState");
    expect(y?.accepts("@time", ctx, spec)).toBe("events.refuse.time");
    // the server has no events of message array fields
    expect(y?.accepts("rover_can_driver_devices_status.data[].device_name", ctx, spec)).toBe(
      "events.refuse.child",
    );
    expect(y?.accepts("joint_states.name", ctx, spec)).toBe("events.refuse.notState");
  });

  it("apply keeps the lane fields with canonical encodings and resets the style", () => {
    let from: ViewSpec = emptyViewSpec("timeseries");
    from = addFieldToSpec(from, "@time", "x");
    from = addFieldToSpec(from, "vesc1_current.data", "y");
    from = addFieldToSpec(from, "autonomy_manager_state.state", "y");
    from = addFieldToSpec(from, "errors_counter.data", "split");
    from = addFieldToSpec(from, "estop.data", "tooltip");
    from = {
      ...from,
      title: "kept",
      encodings: {
        ...from.encodings,
        y: from.encodings.y.map((e) => ({ ...e, use_stamp: true, time_format: "since_start" })),
      },
      align: { base: "vesc1_current", method: "nearest", tolerance_s: null },
      style: { axes: { "vesc1_current.data": 1 } },
    };
    const applied = mark?.apply(from, ctx);
    expect(applied?.kind).toBe("events");
    expect(applied?.id).toBe(from.id);
    expect(applied?.title).toBe("kept");
    expect(applied?.encodings.x).toBeNull();
    expect(applied?.encodings.split).toBeNull();
    expect(applied?.encodings.y).toEqual([
      {
        field: "autonomy_manager_state.state",
        aggregate: null,
        bin: null,
        time_format: null,
        use_stamp: false,
      },
    ]);
    expect(applied?.encodings.tooltip.map((e) => e.field)).toEqual(["estop.data"]);
    expect(applied?.align).toBeNull();
    expect(applied?.style).toEqual({});
    // its own style stays
    const own = { ...emptyViewSpec("events"), style: { hidden: ["a"] } };
    expect(mark?.apply(own, ctx).style).toEqual({ hidden: ["a"] });
  });

  it("offers a Tooltip shelf of single values of the main table", () => {
    const tooltip = shelf("tooltip");
    const spec = emptyViewSpec("events");
    expect(tooltip).toMatchObject({ multiple: true, aggregate: false, bin: false });
    for (const f of ["vesc1_current.data", "estop.data", "autonomy_manager_state.state"]) {
      expect(tooltip?.accepts(f, ctx, spec)).toBe(true);
    }
    expect(tooltip?.accepts("@time", ctx, spec)).toBe("events.refuse.time");
    expect(tooltip?.accepts("nosuch_topic.data", ctx, spec)).toBe("events.refuse.unknown");
    expect(tooltip?.accepts("joint_states.position", ctx, spec)).toBe("events.refuse.tooltipList");
    expect(tooltip?.accepts("rover_can_driver_devices_status.data[].device_name", ctx, spec)).toBe(
      "events.refuse.child",
    );
  });

  it("exports images and data", () => {
    expect(eventsType.exporters.map((e) => e.id)).toEqual(["png", "svg", "csv", "json"]);
    expect(eventsType.help).toBe("view.events");
  });

  it("keepStyleValid forgets removed lanes, so a field added again is shown", () => {
    let spec: ViewSpec = emptyViewSpec("events");
    spec = addFieldToSpec(spec, "estop.data", "y");
    spec = {
      ...spec,
      style: {
        hidden: ["estop.data", "errors_counter.data"],
        laneOrder: ["errors_counter.data", "estop.data"],
        other: 1,
      },
    };
    const kept = eventsType.keepStyleValid?.(spec, ctx);
    expect(kept?.style).toEqual({ hidden: ["estop.data"], laneOrder: ["estop.data"], other: 1 });
    // nothing to forget: the same spec
    expect(eventsType.keepStyleValid?.(kept as ViewSpec, ctx)).toBe(kept);
  });
});
