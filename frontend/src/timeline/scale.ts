// The time axis of the timeline: ns to px and back, and tick positions with their labels.
import type { Interval } from "../model/generated/Interval";
import { formatTime } from "../model/time";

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
/** Tick steps in ns; below 1 s only for clock labels (relative labels have whole seconds). */
const SUB_SECOND_STEPS = [1e8, 2e8, 5e8];
const STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400,
].map((s) => s * S);
/** The largest step; longer sessions use whole multiples of it. */
const DAY = 86400 * S;

/** Offset of the browser's time zone from UTC at `ns`, in ns (east positive). */
function zoneOffsetNs(ns: number): number {
  return -new Date(ns / 1e6).getTimezoneOffset() * 60 * S;
}

/**
 * Ticks of the axis with labels: in "relative" mode every step from `startNs` ("T+00:02:00"), in
 * "clock" mode on whole steps of the clock in UTC or in the browser's time zone ("22:14:00",
 * with the fraction for steps below 1 s). The step is the smallest one that keeps ticks
 * MIN_TICK_SPACING_PX apart.
 */
export function niceTicks(
  s: TimeScale,
  mode: "clock" | "relative",
  utc: boolean,
  startNs: number,
): { ns: number; label: string }[] {
  const span = s.t1 - s.t0;
  if (!(span > 0) || !(s.width > 0)) return [];
  const minStep = (span / s.width) * MIN_TICK_SPACING_PX;
  const steps = mode === "clock" ? [...SUB_SECOND_STEPS, ...STEPS] : STEPS;
  const step = steps.find((st) => st >= minStep) ?? Math.ceil(minStep / DAY) * DAY;
  // origin: a time where a tick falls; ticks are origin + k * step
  const offset = mode === "relative" ? -startNs : utc ? 0 : zoneOffsetNs(s.t0);
  const first = Math.ceil((s.t0 + offset) / step) * step - offset;
  const out: { ns: number; label: string }[] = [];
  for (let k = 0; ; k++) {
    const ns = first + k * step;
    if (ns > s.t1) break;
    const label =
      mode === "relative"
        ? formatTime(ns, "since_start", startNs, utc)
        : formatTime(ns, "clock", startNs, utc, step);
    out.push({ ns, label });
  }
  return out;
}
