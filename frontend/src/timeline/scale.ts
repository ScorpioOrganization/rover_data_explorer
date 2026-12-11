// The time axis of the timeline: ns to px and back, and tick positions with their labels.
import type { Interval } from "../model/generated/Interval";
import { formatTime, type TimeMode } from "../model/time";

export interface TimeScale {
  t0: number;
  t1: number;
  width: number;
  /** px from the left of the axis (not clamped). */
  x(ns: number): number;
  /** ns at px from the left of the axis (not clamped). */
  t(px: number): number;
}

/** A linear scale of `domain` onto [0, width]; an empty domain or width maps everything to 0. */
export function makeScale(domain: Interval, width: number): TimeScale {
  const t0 = domain.t0_ns;
  const t1 = domain.t1_ns;
  const span = t1 - t0;
  const ok = span > 0 && width > 0;
  return {
    t0,
    t1,
    width,
    // ns near 1.7e18: subtract first, so the ratio is computed on small numbers
    x: (ns) => (ok ? ((ns - t0) / span) * width : 0),
    t: (px) => (ok ? t0 + (px / width) * span : t0),
  };
}

/** Ticks are at least this far apart, in px. */
export const MIN_TICK_SPACING_PX = 80;

const S = 1e9;
/** Tick steps in ns; below 1 s only for clock labels (since start labels have whole seconds). */
const SUB_SECOND_STEPS = [1e8, 2e8, 5e8];
const STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400,
].map((s) => s * S);
/** The largest step; longer sessions use whole multiples of it. */
const DAY = 86400 * S;

/**
 * Local clock ticks with a step of at least this are placed on whole steps of the local clock
 * one by one (fromWall); shorter steps divide an hour and use the zone offset at the start.
 */
const LOCAL_ALIGN_STEP = 7200 * S;

/** Offset of the browser's time zone from UTC at `ns`, in ns (east positive). */
function zoneOffsetNs(ns: number): number {
  return -new Date(ns / 1e6).getTimezoneOffset() * 60 * S;
}

/**
 * The time `ns` at which the local clock reads `wall` (a local clock time counted like ns since
 * the epoch), or null when the clock never reads it (skipped by a change to summer time). Of two
 * times with the same reading (the change back) one is taken.
 */
function fromWall(wall: number): number | null {
  const guess = wall - zoneOffsetNs(wall);
  const ns = wall - zoneOffsetNs(guess);
  return ns + zoneOffsetNs(ns) === wall ? ns : null;
}

/**
 * Ticks of the axis with labels: in "since_start" mode every step from `startNs` ("T+00:02:00";
 * the recorded start ctx.startNs, not the widened start of sessionWindow), in "clock" mode on
 * whole steps of the clock in UTC or in the browser's time zone ("22:14:00", with the fraction
 * for steps below 1 s). Local ticks stay on whole steps of the local clock across a change of the
 * zone offset (summer time); with steps of 2 h and more the repeated autumn hour gets one tick. The step is the smallest one that keeps ticks MIN_TICK_SPACING_PX
 * apart.
 */
export function niceTicks(
  s: TimeScale,
  mode: TimeMode,
  utc: boolean,
  startNs: number,
): { ns: number; label: string }[] {
  const span = s.t1 - s.t0;
  if (!(span > 0) || !(s.width > 0)) return [];
  const minStep = (span / s.width) * MIN_TICK_SPACING_PX;
  const steps = mode === "clock" ? [...SUB_SECOND_STEPS, ...STEPS] : STEPS;
  const step = steps.find((st) => st >= minStep) ?? Math.ceil(minStep / DAY) * DAY;
  const out: { ns: number; label: string }[] = [];
  if (mode === "clock" && !utc && step >= LOCAL_ALIGN_STEP) {
    // whole steps of the local clock, each turned back into a time with its own zone offset
    const first = Math.ceil((s.t0 + zoneOffsetNs(s.t0)) / step) * step;
    for (let k = 0; ; k++) {
      const wall = first + k * step;
      if (wall > s.t1 + DAY) break; // no zone is a day off UTC: past the end for sure
      const ns = fromWall(wall);
      if (ns === null || ns < s.t0) continue;
      if (ns > s.t1) break;
      out.push({ ns, label: formatTime(ns, "clock", startNs, utc, step) });
    }
    return out;
  }
  // origin: a time where a tick falls; ticks are origin + k * step. Steps below 2 h divide an
  // hour, so the zone offset at the start keeps local ticks on whole steps after a change of a
  // whole hour too, and the repeated autumn hour keeps its ticks.
  const offset =
    mode === "since_start" ? -startNs : mode === "clock" && !utc ? zoneOffsetNs(s.t0) : 0;
  const first = Math.ceil((s.t0 + offset) / step) * step - offset;
  for (let k = 0; ; k++) {
    const ns = first + k * step;
    if (ns > s.t1) break;
    out.push({ ns, label: formatTime(ns, mode, startNs, utc, step) });
  }
  return out;
}
