// Text of times and durations. Times are ns since the Unix epoch (numbers, see docs/api.md).
import type { Encoding } from "./generated/Encoding";
import type { Interval } from "./generated/Interval";
import type { TimeFormat } from "./generated/TimeFormat";

const pad2 = (n: number) => String(n).padStart(2, "0");

/** "h:mm:ss" with at least two digit fields for hours, minutes and seconds. */
function hms(totalS: number): string {
  const h = Math.floor(totalS / 3600);
  const m = Math.floor((totalS % 3600) / 60);
  const s = totalS % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

/**
 * Clock time "13:21:42" in the browser's time zone, or in UTC. `stepNs` is the step of the axis
 * the label is for: below 1 s the fraction of the second is added, with as many digits as the
 * step needs (".3" for a step of 0.1 s to 0.9 s, at most 3 digits). Fractions are cut, not
 * rounded, so a label never shows a later time than its value.
 */
export function formatClock(ns: number, utc: boolean, stepNs?: number): string {
  const ms = Math.floor(ns / 1e6);
  const d = new Date(ms);
  const h = utc ? d.getUTCHours() : d.getHours();
  const m = utc ? d.getUTCMinutes() : d.getMinutes();
  const s = utc ? d.getUTCSeconds() : d.getSeconds();
  const text = `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  if (stepNs === undefined || !(stepNs > 0) || stepNs >= 1e9) return text;
  const digits = Math.min(3, Math.ceil(-Math.log10(stepNs / 1e9) - 1e-9));
  const fraction = String(((ms % 1000) + 1000) % 1000).padStart(3, "0");
  return `${text}.${fraction.slice(0, digits)}`;
}

/**
 * Date and clock time "2026-11-29 13:21:42" (whole seconds, cut) in the browser's time zone, or
 * in UTC: the rule of formatClock, so a time shown with a date matches the timeline and axes.
 */
export function formatDateTime(ns: number, utc: boolean): string {
  const d = new Date(Math.floor(ns / 1e6));
  const y = utc ? d.getUTCFullYear() : d.getFullYear();
  const mo = utc ? d.getUTCMonth() : d.getMonth();
  const day = utc ? d.getUTCDate() : d.getDate();
  return `${y}-${pad2(mo + 1)}-${pad2(day)} ${formatClock(ns, utc)}`;
}

/**
 * Time since the session start, "T+00:23:41" ("T-..." before the start). `stepNs` below 1 s adds
 * the fraction of the second as formatClock does ("T+00:23:41.250" for a step of 1 ms); the
 * fraction is cut towards the start, like the seconds.
 */
export function formatSinceStart(ns: number, startNs: number, stepNs?: number): string {
  const diff = Math.abs(ns - startNs);
  const text = `T${ns < startNs ? "-" : "+"}${hms(Math.floor(diff / 1e9))}`;
  if (stepNs === undefined || !(stepNs > 0) || stepNs >= 1e9) return text;
  const digits = Math.min(3, Math.ceil(-Math.log10(stepNs / 1e9) - 1e-9));
  const fraction = String(Math.floor(diff / 1e6) % 1000).padStart(3, "0");
  return `${text}.${fraction.slice(0, digits)}`;
}

/** Seconds since the session start with one decimal, "1421.0 s". */
export function formatSeconds(ns: number, startNs: number): string {
  return `${((ns - startNs) / 1e9).toFixed(1)} s`;
}

/** A duration: "0:42", "4:12", "1:02:03" (whole seconds, cut; negative counts as 0). */
export function formatDuration(ns: number): string {
  const total = Math.max(0, Math.floor(ns / 1e9));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

/**
 * How times read where no Time chip says otherwise: the "Since start" switch of the timeline
 * (useTimeStore timeMode).
 */
export type TimeMode = "clock" | "since_start";

/**
 * The format of the Time encoding `enc`: its own time_format, else the timeline's mode (a null
 * time_format means "like the timeline", owner decision O3).
 */
export function effectiveTimeFormat(enc: Encoding | null | undefined, mode: TimeMode): TimeFormat {
  return enc?.time_format ?? mode;
}

/** A time in the given format; `stepNs` as in formatClock (used by "clock" only). */
export function formatTime(
  ns: number,
  fmt: TimeFormat,
  startNs: number,
  utc: boolean,
  stepNs?: number,
): string {
  switch (fmt) {
    case "clock":
      return formatClock(ns, utc, stepNs);
    case "since_start":
      return formatSinceStart(ns, startNs);
    case "seconds_since_start":
      return formatSeconds(ns, startNs);
  }
}

/**
 * Slack of sessionWindow in ns: two steps of a double near 1.8e18 (256 ns each). A time read
 * from JSON is the nearest double, up to 128 ns off the recorded integer.
 */
const SESSION_SLACK_NS = 512;

/**
 * The whole session as a window: [start_ns, end_ns + 1), widened by SESSION_SLACK_NS on both
 * sides. Without it a start rounded up (or an end rounded down) by JSON would leave the first
 * (or last) sample of the session out of every view, export and condition over the whole
 * session. Both bounds stay multiples of 256 ns, so they are exact doubles.
 */
export function sessionWindow(startNs: number, endNs: number): Interval {
  return { t0_ns: startNs - SESSION_SLACK_NS, t1_ns: endNs + SESSION_SLACK_NS };
}
