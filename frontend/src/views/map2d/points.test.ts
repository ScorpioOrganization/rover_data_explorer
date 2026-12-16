import { describe, expect, it } from "vitest";
import { makeSchemaContext } from "../../model/schemaContext";
import { at } from "../../test/fixtures/schema";
import { TEST_SCHEMA, makeTable } from "../common2d";
import { areaCondition } from "./area";
import { defaults } from "./defaults";
import { latestPolyline, pathSeriesData } from "./pathSeries";
import { robotAt } from "./robot";

const ns = (s: number) => BigInt(at(s));
const HOLD = 2.5e9;

describe("pathSeriesData", () => {
  it("path series puts a null between segments", () => {
    const t = makeTable({
      x: [0, 1, 1000],
      y: [0, 0, 0],
      color: [null, null, null],
      segment: [0, 0, 1],
      t_ns: [0, 1, 2],
    });
    expect(pathSeriesData(t)).toEqual([
      [0, 0, null],
      [1, 0, null],
      [null, null, null],
      [1000, 0, null],
    ]);
  });
});

describe("latestPolyline", () => {
  const t = makeTable({
    x: [0, 15, 30, 1005, 1030],
    y: [0, 0, 0, 0, 0],
    color: [null, null, null, null, null],
    segment: [0, 0, 0, 1, 1],
    t_ns: [ns(10), ns(10), ns(10), ns(130), ns(130)],
  });

  it("shows the newest planned path at the playhead", () => {
    expect(latestPolyline(t, at(60))).toEqual([
      [0, 0],
      [15, 0],
      [30, 0],
    ]);
    expect(latestPolyline(t, at(130))).toEqual([
      [1005, 0],
      [1030, 0],
    ]);
  });

  it("is empty before the first path", () => {
    expect(latestPolyline(t, at(9))).toEqual([]);
  });
});

describe("robotAt", () => {
  const t = makeTable({
    x: [58, 59, 1000],
    y: [0, 1, 0],
    color: [null, 1.5, 0],
    segment: [0, 0, 1],
    t_ns: [ns(58), ns(59), ns(120)],
  });

  it("places the robot at the last pose before the playhead", () => {
    expect(robotAt(t, at(58.5), HOLD)).toEqual({ x: 58, y: 0, yaw: null });
    expect(robotAt(t, at(61), HOLD)).toMatchObject({ x: 59, y: 1 });
    expect(robotAt(t, at(57), HOLD)).toBeNull();
  });

  it("hides the robot when the pose is older than its hold", () => {
    expect(robotAt(t, at(90), HOLD)).toBeNull();
  });

  it("uses yaw from the color column", () => {
    expect(robotAt(t, at(60), HOLD)?.yaw).toBe(1.5);
  });

  it("keeps the robot between two points of a thinned segment", () => {
    // every 10 s of a 1 Hz pose: longer than the hold, but the topic was not silent
    const thin = makeTable({
      x: [0, 10],
      y: [0, 0],
      color: [0, 0],
      segment: [0, 0],
      t_ns: [ns(0), ns(10)],
    });
    expect(robotAt(thin, at(8), HOLD)).toMatchObject({ x: 0 });
    expect(robotAt(thin, at(20), HOLD)).toBeNull();
  });
});

describe("areaCondition", () => {
  it("creates an InArea highlight condition with sorted bounds", () => {
    const spec = defaults(makeSchemaContext(TEST_SCHEMA));
    const c = areaCondition(spec, { x: [10, 0], y: [-3, 4] });
    expect(c).toMatchObject({
      expr: {
        type: "in_area",
        x: "robot_pose.pose.position.x",
        y: "robot_pose.pose.position.y",
        x0: 0,
        x1: 10,
        y0: -3,
        y1: 4,
      },
      min_duration_s: null,
      mode: "highlight",
      enabled: true,
    });
    expect(c.id).not.toBe("");
  });
});
