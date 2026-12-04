import { describe, expect, it } from "vitest";
import {
  TIME_FIELD,
  entryOf,
  formatFieldRef,
  isChildField,
  isTime,
  parseFieldRef,
} from "./fieldRef";

describe("fieldRef", () => {
  it("parses and formats every segment kind", () => {
    const child = parseFieldRef("rover_can_driver_devices_status.data[].restart_counter");
    expect(child).toEqual({
      entry: "rover_can_driver_devices_status",
      path: [{ field: "data" }, { each: true }, { field: "restart_counter" }],
    });
    const element = parseFieldRef("machine_resources.cpu_percent[0]");
    expect(element).toEqual({
      entry: "machine_resources",
      path: [{ field: "cpu_percent" }, { index: 0 }],
    });
    const time = parseFieldRef(TIME_FIELD);
    expect(time).toEqual({ entry: "@time", path: [] });
    for (const s of [
      "rover_can_driver_devices_status.data[].restart_counter",
      "machine_resources.cpu_percent[0]",
      "robot_pose.pose.position.x",
      "o.a[].b[]",
      "@time",
    ]) {
      expect(formatFieldRef(parseFieldRef(s))).toBe(s);
    }
  });

  it("rejects bad references", () => {
    for (const bad of ["", "robot_pose", ".x", "a..b", "a.[0]", "a.b[x]", "a.b[0", "a.b]"]) {
      expect(() => parseFieldRef(bad), bad).toThrow();
    }
  });

  it("entryOf returns null for @time", () => {
    expect(entryOf("@time")).toBeNull();
    expect(entryOf("robot_pose.pose.position.x")).toBe("robot_pose");
    expect(isTime("@time")).toBe(true);
    expect(isTime("robot_pose.pose.position.x")).toBe(false);
    expect(isChildField("rover_can_driver_devices_status.data[].restart_counter")).toBe(true);
    expect(isChildField("machine_resources.cpu_percent[0]")).toBe(false);
  });
});
