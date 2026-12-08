import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { markerKind, registerTimelineLane, useTimelineLanes, type TimelineLaneDef } from "./lanes";

const lane = (id: string, order: number, label = `test.${id}`): TimelineLaneDef => ({
  id,
  order,
  label,
  height: 10,
  visible: () => true,
  Component: () => null,
});

describe("lanes", () => {
  it("sorts registered lanes and replaces by id", () => {
    registerTimelineLane(lane("b", 20));
    registerTimelineLane(lane("a", 10));
    const { result } = renderHook(() => useTimelineLanes());
    expect(result.current.map((l) => l.id)).toEqual(["a", "b"]);
    act(() => registerTimelineLane(lane("b", 5, "test.replaced")));
    expect(result.current.map((l) => l.id)).toEqual(["b", "a"]);
    expect(result.current[0]?.label).toBe("test.replaced");
    act(() => registerTimelineLane(lane("c", 10)));
    // equal order: registration order
    expect(result.current.map((l) => l.id)).toEqual(["b", "a", "c"]);
  });

  it("markerKind maps errors and warnings counters", () => {
    expect(markerKind("counter:errors_counter.data")).toBe("error");
    expect(markerKind("counter:errors_counter")).toBe("error");
    expect(markerKind("counter:warnings_counter.data")).toBe("warn");
    expect(markerKind("counter:rover_can_driver_devices_status.restarts")).toBe("other");
    expect(markerKind("counter:errors_counter_old.data")).toBe("other");
    expect(markerKind("state:errors_counter.data")).toBe("other");
  });
});
