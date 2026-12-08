import { afterEach, describe, expect, it } from "vitest";
import { formatClock } from "../model/time";
import { S0, at } from "../test/fixtures/schema";
import { makeScale, niceTicks } from "./scale";

const session = { t0_ns: S0, t1_ns: at(600) };
const savedTz = process.env.TZ;

afterEach(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

describe("scale", () => {
  it("maps ns to px and back", () => {
    const s = makeScale(session, 600);
    expect(s).toMatchObject({ t0: S0, t1: at(600), width: 600 });
    expect(s.x(S0)).toBe(0);
    expect(s.x(at(600))).toBe(600);
    expect(s.x(at(150))).toBeCloseTo(150, 6);
    expect(Math.abs(s.t(450) - at(450))).toBeLessThanOrEqual(1000);
    expect(Math.abs(s.t(s.x(at(123.4))) - at(123.4))).toBeLessThanOrEqual(1000);
    // an empty domain or width gives finite positions
    const empty = makeScale({ t0_ns: S0, t1_ns: S0 }, 0);
    expect(Number.isFinite(empty.x(at(1)))).toBe(true);
    expect(Number.isFinite(empty.t(10))).toBe(true);
  });

  it("ticks in relative mode read T+mm:ss", () => {
    // 600 s over 600 px: ticks at least 80 px apart, so every 2 minutes
    const ticks = niceTicks(makeScale(session, 600), "relative", false, S0);
    expect(ticks.map((t) => t.label)).toEqual([
      "T+00:00:00",
      "T+00:02:00",
      "T+00:04:00",
      "T+00:06:00",
      "T+00:08:00",
      "T+00:10:00",
    ]);
    expect(ticks.map((t) => t.ns)).toEqual([0, 120, 240, 360, 480, 600].map(at));
    // a wider axis gets a finer step
    const fine = niceTicks(makeScale(session, 6000), "relative", true, S0);
    expect(fine[1]?.label).toBe("T+00:00:10");
  });

  it("ticks in clock mode follow the utc switch", () => {
    const s = makeScale(session, 600);
    // S0 is 22:13:20 UTC; the first whole 2 minutes after it is 22:14:00
    const utc = niceTicks(s, "clock", true, S0);
    expect(utc.slice(0, 3).map((t) => t.label)).toEqual(["22:14:00", "22:16:00", "22:18:00"]);
    expect(utc[0]?.ns).toBe(S0 + 40e9);

    // Kathmandu is UTC+5:45: local ticks fall on whole local 2 minutes (04:00 is 22:15 UTC)
    process.env.TZ = "Asia/Kathmandu";
    const local = niceTicks(s, "clock", false, S0);
    expect(local.slice(0, 3).map((t) => t.label)).toEqual(["04:00:00", "04:02:00", "04:04:00"]);
    expect(local[0]?.ns).toBe(S0 + 100e9);
    for (const t of local) expect(t.label).toBe(formatClock(t.ns, false));
  });

  it("clock ticks below a second show the fraction", () => {
    const s = makeScale({ t0_ns: S0, t1_ns: at(2) }, 1000);
    const ticks = niceTicks(s, "clock", true, S0);
    expect(ticks.slice(0, 3).map((t) => t.label)).toEqual([
      "22:13:20.0",
      "22:13:20.2",
      "22:13:20.4",
    ]);
  });
});
