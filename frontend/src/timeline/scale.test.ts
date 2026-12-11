import { afterEach, describe, expect, it } from "vitest";
import { formatClock, formatSinceStart, sessionWindow } from "../model/time";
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

  it("ticks in since start mode read T+mm:ss", () => {
    // 600 s over 600 px: ticks at least 80 px apart, so every 2 minutes
    const ticks = niceTicks(makeScale(session, 600), "since_start", false, S0);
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
    const fine = niceTicks(makeScale(session, 6000), "since_start", true, S0);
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

  it("since start ticks count from ctx.startNs, not the widened session start", () => {
    // a recorded start that is not a multiple of 512 ns (an exact double near 1.7e18)
    const start = S0 + 768;
    const widened = sessionWindow(start, start + 600e9);
    expect(widened.t0_ns).not.toBe(start);
    const ticks = niceTicks(makeScale(widened, 600), "since_start", false, start);
    expect(ticks[0]).toEqual({ ns: start, label: "T+00:00:00" });
    for (const [k, t] of ticks.entries()) {
      expect(t.ns - start).toBe(k * 120e9);
      expect(t.label).toBe(formatSinceStart(t.ns, start));
    }
  });

  it("2 h clock ticks stay on whole local hours across a DST change", () => {
    // Warsaw leaves summer time on 2026-10-25 at 01:00 UTC (03:00 CEST becomes 02:00 CET)
    process.env.TZ = "Europe/Warsaw";
    const t0 = Date.UTC(2026, 9, 24, 20) * 1e6; // 22:00 CEST
    const t1 = Date.UTC(2026, 9, 25, 8) * 1e6; // 09:00 CET
    // 12 h over 600 px: ticks at least 80 px apart, so every 2 hours
    const ticks = niceTicks(makeScale({ t0_ns: t0, t1_ns: t1 }, 600), "clock", false, t0);
    expect(ticks.map((t) => t.label)).toEqual([
      "22:00:00",
      "00:00:00",
      "02:00:00",
      "04:00:00",
      "06:00:00",
      "08:00:00",
    ]);
    for (const t of ticks) expect(t.label).toBe(formatClock(t.ns, false));
    // the spring change skips 02:00 local: no tick claims a time the clock never showed
    const s0 = Date.UTC(2026, 2, 28, 21) * 1e6; // 22:00 CET
    const s1 = Date.UTC(2026, 2, 29, 9) * 1e6; // 11:00 CEST
    const spring = niceTicks(makeScale({ t0_ns: s0, t1_ns: s1 }, 600), "clock", false, s0);
    expect(spring.map((t) => t.label)).toEqual([
      "22:00:00",
      "00:00:00",
      "04:00:00",
      "06:00:00",
      "08:00:00",
      "10:00:00",
    ]);
  });

  it("clock ticks below 2 h stay every step across both DST changes", () => {
    process.env.TZ = "Europe/Warsaw";
    const H = 3600e9;
    // 6 h around each change (01:00 UTC): autumn repeats 02:00-03:00 local, spring skips it
    const changes = { autumn: Date.UTC(2026, 9, 25, 1), spring: Date.UTC(2026, 2, 29, 1) };
    for (const [name, ms] of Object.entries(changes)) {
      const t0 = ms * 1e6 - 3 * H;
      const t1 = ms * 1e6 + 3 * H;
      // 6 h over this many px: ticks at least 80 px apart give the step
      for (const [stepS, width] of [
        [900, 1920],
        [1800, 960],
        [3600, 480],
      ] as const) {
        const ticks = niceTicks(makeScale({ t0_ns: t0, t1_ns: t1 }, width), "clock", false, t0);
        const at = `${name} ${stepS} s`;
        expect(ticks[0]?.ns, at).toBe(t0);
        expect(ticks.at(-1)?.ns, at).toBe(t1);
        for (let k = 1; k < ticks.length; k++) {
          expect((ticks[k] as { ns: number }).ns - (ticks[k - 1] as { ns: number }).ns, at).toBe(
            stepS * 1e9,
          );
        }
        for (const t of ticks) {
          expect(t.label, at).toBe(formatClock(t.ns, false));
          expect(Number(t.label.slice(3, 5)) % Math.min(60, stepS / 60), at).toBe(0);
        }
      }
    }
  });
});
