import { describe, expect, it } from "vitest";
import { S0 } from "../test/fixtures/schema";
import type { Encoding } from "./generated/Encoding";
import {
  effectiveTimeFormat,
  formatClock,
  formatDateTime,
  formatDuration,
  formatSeconds,
  formatSinceStart,
  formatTime,
  sessionWindow,
} from "./time";

const s = (seconds: number) => seconds * 1e9;

describe("time", () => {
  it("formats since start as T+hh:mm:ss", () => {
    expect(formatSinceStart(S0 + s(1421), S0)).toBe("T+00:23:41");
    expect(formatSinceStart(S0, S0)).toBe("T+00:00:00");
    expect(formatSinceStart(S0 + s(3723.9), S0)).toBe("T+01:02:03");
  });

  it("formats clock in UTC when asked", () => {
    expect(formatClock(S0, true)).toBe("22:13:20");
    expect(formatClock(S0 + s(0.35), true, s(0.5))).toBe("22:13:20.3");
    expect(formatClock(S0 + s(0.35), true, s(1))).toBe("22:13:20");
  });

  it("formats clock in the browser time zone by default", () => {
    const d = new Date(S0 / 1e6);
    const pad = (n: number) => String(n).padStart(2, "0");
    const local = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    expect(formatClock(S0, false)).toBe(local);
  });

  it("formats date and clock with the clock's time zone rule", () => {
    expect(formatDateTime(S0, true)).toBe("2023-11-14 22:13:20");
    expect(formatDateTime(S0 + s(0.999), true)).toBe("2023-11-14 22:13:20");
    const d = new Date(S0 / 1e6);
    const pad = (n: number) => String(n).padStart(2, "0");
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    expect(formatDateTime(S0, false)).toBe(`${date} ${formatClock(S0, false)}`);
  });

  it("formats seconds since start with one decimal", () => {
    expect(formatSeconds(S0 + s(1421), S0)).toBe("1421.0 s");
    expect(formatSeconds(S0 + s(12.34), S0)).toBe("12.3 s");
  });

  it("formats durations", () => {
    expect(formatDuration(s(42))).toBe("0:42");
    expect(formatDuration(s(252))).toBe("4:12");
    expect(formatDuration(s(3723))).toBe("1:02:03");
    expect(formatDuration(0)).toBe("0:00");
  });

  it("effectiveTimeFormat keeps an explicit format and else takes the mode", () => {
    const enc = (time_format: Encoding["time_format"]): Encoding => ({
      field: "@time",
      aggregate: null,
      bin: null,
      time_format,
      use_stamp: false,
    });
    expect(effectiveTimeFormat(enc(null), "clock")).toBe("clock");
    expect(effectiveTimeFormat(enc(null), "since_start")).toBe("since_start");
    expect(effectiveTimeFormat(null, "since_start")).toBe("since_start");
    expect(effectiveTimeFormat(undefined, "clock")).toBe("clock");
    expect(effectiveTimeFormat(enc("clock"), "since_start")).toBe("clock");
    expect(effectiveTimeFormat(enc("seconds_since_start"), "clock")).toBe("seconds_since_start");
    expect(effectiveTimeFormat(enc("since_start"), "clock")).toBe("since_start");
  });

  it("since start shows the fraction of the second for a step below 1 s", () => {
    // whole multiples of 4 ms, so S0 + t is an exact double
    const t = S0 + 100_348_000_000;
    expect(formatSinceStart(t, S0, 1e6)).toBe("T+00:01:40.348");
    expect(formatSinceStart(t, S0, s(0.5))).toBe("T+00:01:40.3");
    expect(formatSinceStart(t, S0, s(1))).toBe("T+00:01:40");
    expect(formatSinceStart(t, S0)).toBe("T+00:01:40");
    expect(formatSinceStart(S0 - 248_000_000, S0, 1e6)).toBe("T-00:00:00.248");
  });

  it("formatTime picks the format", () => {
    expect(formatTime(S0 + s(1421), "since_start", S0, true)).toBe("T+00:23:41");
    expect(formatTime(S0 + s(1421), "seconds_since_start", S0, true)).toBe("1421.0 s");
    expect(formatTime(S0, "clock", S0, true)).toBe("22:13:20");
  });
});

describe("sessionWindow", () => {
  // Times near 1.8e18 ns are doubles in the browser, 256 ns apart: a start or end read from JSON
  // is rounded to the nearest one, up to 128 ns later or earlier than the recorded time.
  it("keeps the first and the last sample when the JSON numbers round either way", () => {
    const start = 1_795_946_400_015_718_792n; // drive_short_v3: rounds up to ...719_000
    for (let k = 0n; k < 256n; k += 17n) {
      const t0 = start + k;
      const t1 = t0 + 600_000_000_000n + k * 3n;
      const w = sessionWindow(Number(t0), Number(t1));
      // what the server parses: the shortest text JSON.stringify writes for the double
      expect(BigInt(String(w.t0_ns)) <= t0, `start + ${k}`).toBe(true);
      expect(BigInt(String(w.t1_ns)) > t1, `end of start + ${k}`).toBe(true);
    }
  });

  it("is the session [start, end + 1) widened by less than a microsecond", () => {
    const w = sessionWindow(S0, S0 + s(60));
    expect(w.t0_ns).toBeLessThanOrEqual(S0);
    expect(S0 - w.t0_ns).toBeLessThan(1000);
    expect(w.t1_ns).toBeGreaterThan(S0 + s(60));
    expect(w.t1_ns - (S0 + s(60))).toBeLessThan(1000);
  });
});
