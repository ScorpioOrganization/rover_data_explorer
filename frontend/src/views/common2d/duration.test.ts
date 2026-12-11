import i18n from "i18next";
import { describe, expect, it } from "vitest";
import "../../i18n";
import { formatDurationS } from "./duration";

const t = i18n.t;

describe("formatDurationS", () => {
  it("formats seconds, minutes and hours", () => {
    expect([0.4, 10, 80, 3725].map((s) => formatDurationS(s, t))).toEqual([
      "0.4 s",
      "10 s",
      "1 min 20 s",
      "1 h 2 min",
    ]);
  });

  it("drops empty parts", () => {
    expect([0, 5, 60, 120, 3600, 7200].map((s) => formatDurationS(s, t))).toEqual([
      "0 s",
      "5 s",
      "1 min",
      "2 min",
      "1 h",
      "2 h",
    ]);
  });

  it("rounds without showing 60 s or 10.0 s", () => {
    expect([9.96, 59.6, 12.4, 3599.6].map((s) => formatDurationS(s, t))).toEqual([
      "10 s",
      "1 min",
      "12 s",
      "1 h",
    ]);
  });

  it("shows 0 s for a value that is no positive number", () => {
    expect([-5, NaN, Infinity].map((s) => formatDurationS(s, t))).toEqual(["0 s", "0 s", "0 s"]);
  });
});
