import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  eventLaneLabel,
  markerKind,
  registerTimelineLane,
  useTimelineLanes,
  type TimelineLaneDef,
} from "./lanes";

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

  it("labels an element lane with the field label and the element", () => {
    const counter = "counter:rover_can_driver_devices_status.data[].restart_counter";
    expect(eventLaneLabel(`${counter}@right_front`)).toBe("restart_counter (right_front)");
    expect(eventLaneLabel(`${counter}@a@b`)).toBe("restart_counter (a@b)");
    expect(eventLaneLabel(`${counter}@3`, () => "Restarts")).toBe("Restarts (3)");
    // a lane of the main table keeps its whole field reference
    expect(eventLaneLabel("counter:errors_counter.data")).toBe("errors_counter.data");
    expect(eventLaneLabel("gap:robot_pose")).toBe("robot_pose");
    expect(markerKind(`${counter}@errors_counter`)).toBe("other");
  });
});
