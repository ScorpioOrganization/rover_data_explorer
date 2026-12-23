import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCENE3D_SETTINGS } from "../config";
import { goesOn, isTimeOf, StaleTimer } from "./follow";

const S = 1e9;
const at = (tNs: number | null, playing = false) => ({ tNs, playing });
const lag = SCENE3D_SETTINGS.playbackLagS * S;

describe("following the playhead", () => {
  it("takes the same time, or a moment behind while playing, for the asked one", () => {
    expect(isTimeOf(S, at(S))).toBe(true);
    expect(isTimeOf(null, at(null))).toBe(true);
    expect(isTimeOf(S, at(S + 1000))).toBe(false);
    expect(isTimeOf(S, at(S + lag, true))).toBe(true);
    expect(isTimeOf(S, at(S + lag + 1000, true))).toBe(false);
    expect(isTimeOf(2 * S, at(S, true))).toBe(false);
    expect(isTimeOf(null, at(S, true))).toBe(false);
  });

  it("goes on with work for the same time, or while playing forward", () => {
    expect(goesOn(at(S), at(S))).toBe(true);
    expect(goesOn(at(S, true), at(S))).toBe(true);
    expect(goesOn(at(S, true), at(2 * S, true))).toBe(true);
    expect(goesOn(at(S), at(2 * S, true))).toBe(true);
    expect(goesOn(at(S), at(2 * S))).toBe(false);
    // paused and moved: what was begun while playing is not for this time
    expect(goesOn(at(S, true), at(2 * S))).toBe(false);
    expect(goesOn(at(2 * S, true), at(S, true))).toBe(false);
    expect(goesOn(at(null), at(S, true))).toBe(false);
    expect(goesOn(at(S, true), at(null))).toBe(false);
  });
});

describe("stale timer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("drops once after the delay, unless it is current again meanwhile", () => {
    const drop = vi.fn();
    const timer = new StaleTimer(drop);
    const delay = SCENE3D_SETTINGS.staleNoteDelayMs;
    timer.watch(true);
    vi.advanceTimersByTime(delay - 1);
    timer.watch(false);
    vi.advanceTimersByTime(delay);
    expect(drop).not.toHaveBeenCalled();
    timer.watch(true);
    vi.advanceTimersByTime(delay - 1);
    // asked again: the delay does not start over
    timer.watch(true);
    vi.advanceTimersByTime(1);
    expect(drop).toHaveBeenCalledTimes(1);
  });
});
