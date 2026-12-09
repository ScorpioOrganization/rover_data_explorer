import { describe, expect, it } from "vitest";
import { S0 } from "../test/fixtures/schema";
import {
  formatClock,
  formatDateTime,
  formatDuration,
  formatSeconds,
  formatSinceStart,
  formatTime,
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

  it("formatTime picks the format", () => {
    expect(formatTime(S0 + s(1421), "since_start", S0, true)).toBe("T+00:23:41");
    expect(formatTime(S0 + s(1421), "seconds_since_start", S0, true)).toBe("1421.0 s");
    expect(formatTime(S0, "clock", S0, true)).toBe("22:13:20");
  });
});
