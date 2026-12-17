import { beforeEach, describe, expect, it } from "vitest";
import i18n from "../i18n";
import { emptyViewSpec } from "../model/viewSpec";
import { enc, openTestSession, specOf, testCtx, testViewType } from "../test/viewTypes";
import { registerView } from "../views/registry";
import { eventsType } from "../views/events";
import { scatterType } from "../views/scatter";
import { timeSeriesType } from "../views/timeseries";
import { addFieldChecked, stampAvailable } from "./shelfLogic";

registerView(timeSeriesType);
// a kind without a Y shelf
registerView(testViewType("table", "table", () => true, ["tooltip"]));
registerView(eventsType);
registerView(scatterType);

beforeEach(() => openTestSession());

const yFields = (r: ReturnType<typeof addFieldChecked>) =>
  "spec" in r ? r.spec.encodings.y.map((e) => e.field) : r;

describe("addFieldChecked", () => {
  it("adds a field where addFieldToSpec puts it when that shelf takes it", () => {
    const r = addFieldChecked(emptyViewSpec(), "vesc1_current.data", testCtx);
    expect(yFields(r)).toEqual(["vesc1_current.data"]);
    const time = addFieldChecked(emptyViewSpec(), "@time", testCtx);
    expect("spec" in time && time.spec.encodings.x?.field).toBe("@time");
  });

  it("adds element [0] of a list of numbers", () => {
    const r = addFieldChecked(emptyViewSpec(), "joint_states.position", testCtx);
    expect(yFields(r)).toEqual(["joint_states.position[0]"]);
  });

  it("refuses a field the shelf does not take, with the shelf's reason", () => {
    const spec = emptyViewSpec();
    expect(addFieldChecked(spec, "joint_states.name", testCtx)).toEqual({
      refused: i18n.t("timeseries.refuse.notNumeric"),
    });
    expect(
      addFieldChecked(spec, "rover_can_driver_devices_status.data[].device_name", testCtx),
    ).toEqual({ refused: i18n.t("timeseries.refuse.notNumeric") });
  });

  it("refuses a field for a shelf the view's mark does not use", () => {
    const r = addFieldChecked(emptyViewSpec("table"), "vesc1_current.data", testCtx);
    expect(r).toEqual({
      refused: i18n.t("shelves.unused", {
        mark: i18n.t("test.mark.table"),
        shelf: i18n.t("shelves.name.y"),
      }),
    });
  });

  it("replaces the field of a Y that takes one", () => {
    const one = specOf("scatter", { y: [enc("vesc1_current.data")] });
    const r = addFieldChecked(one, "vesc1_temperature.data", testCtx);
    expect(yFields(r)).toEqual(["vesc1_temperature.data"]);
    // the field that is there keeps its options
    const binned = { ...enc("vesc1_current.data"), bin: { width: 2 } };
    const same = addFieldChecked(specOf("scatter", { y: [binned] }), binned.field, testCtx);
    expect("spec" in same && same.spec.encodings.y).toEqual([binned]);
  });

  it("takes a chosen shelf", () => {
    const r = addFieldChecked(emptyViewSpec(), "joint_states.velocity", testCtx, "tooltip");
    expect("spec" in r && r.spec.encodings.tooltip.map((e) => e.field)).toEqual([
      "joint_states.velocity[0]",
    ]);
  });

  it("keeps the align of the result valid", () => {
    const spec = {
      ...specOf("timeseries", { y: [enc("vesc1_current.data")] }),
      align: { base: "robot_pose", method: "previous" as const, tolerance_s: null },
    };
    const r = addFieldChecked(spec, "vesc1_temperature.data", testCtx);
    expect("spec" in r && r.spec.align?.base).toBe("vesc1_current");
  });
});

describe("stampAvailable", () => {
  it("offers the header stamp only where the view type reads it", () => {
    const pose = "robot_pose.pose.position.x";
    expect(stampAvailable(pose, specOf("timeseries", { y: [enc(pose)] }), testCtx)).toBe(true);
    expect(stampAvailable("vesc1_current.data", specOf("timeseries", {}), testCtx)).toBe(false);
    // events (and tables) read receive times only: no switch
    expect(stampAvailable(pose, specOf("events", { y: [enc(pose)] }), testCtx)).toBe(false);
    expect(stampAvailable("@time", specOf("events", { y: [enc(pose)] }), testCtx)).toBe(false);
  });
});
