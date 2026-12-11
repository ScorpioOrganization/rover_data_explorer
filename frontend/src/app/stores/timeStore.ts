// Time of the open session: the global window every view shows (unless pinned), the playhead,
// playback, the hovered time and the clock time zone switch.
import { create } from "zustand";
import type { Interval } from "../../model/generated/Interval";
import type { TimeMode } from "../../model/time";

export const PLAYBACK_SPEEDS = [1, 2, 5, 10, 30, 60] as const;

/** The narrowest window, 100 ms in ns. */
export const MIN_WINDOW_NS = 100_000_000;
/** localStorage key of the UTC switch ("true" or "false"). */
const UTC_KEY = "rde.utc";
/**
 * localStorage key of the time mode, with the values the timeline of M2.16 wrote: "clock" (the
 * default) or "relative" (since start, TimeMode "since_start").
 */
const MODE_KEY = "rde.timeline.mode";

export interface TimeState {
  session: Interval | null;
  window: Interval | null;
  playheadNs: number | null;
  playing: boolean;
  speed: (typeof PLAYBACK_SPEEDS)[number];
  hoverNs: number | null;
  /** Clock times in UTC instead of the browser's time zone; kept in localStorage "rde.utc". */
  utc: boolean;
  /**
   * How times read in the timeline and in every view without a Time format of its own (the
   * "Since start" switch); kept in localStorage "rde.timeline.mode".
   */
  timeMode: TimeMode;
  init(session: Interval, window?: Interval | null, playheadNs?: number | null): void;
  /** Clamped to the session, at least 100 ms wide (widened around its middle). */
  setWindow(w: Interval): void;
  resetWindow(): void;
  /** Clamped to the session. */
  setPlayhead(ns: number): void;
  play(): void;
  pause(): void;
  togglePlay(): void;
  setSpeed(s: TimeState["speed"]): void;
  /** Moves the playhead by max(100 ms, window / 100); from the window start without a playhead. */
  step(dir: -1 | 1): void;
  setHover(ns: number | null): void;
  setUtc(utc: boolean): void;
  setTimeMode(m: TimeMode): void;
}

function readUtc(): boolean {
  try {
    return localStorage.getItem(UTC_KEY) === "true";
  } catch {
    return false; // storage blocked (private mode, policy): default to local time
  }
}

function writeUtc(utc: boolean): void {
  try {
    localStorage.setItem(UTC_KEY, String(utc));
  } catch {
    // storage blocked: the switch still works for this page
  }
}

function readMode(): TimeMode {
  try {
    return localStorage.getItem(MODE_KEY) === "relative" ? "since_start" : "clock";
  } catch {
    return "clock"; // storage blocked: the default
  }
}

function writeMode(mode: TimeMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode === "since_start" ? "relative" : "clock");
  } catch {
    // storage blocked: the switch still works for this page
  }
}

function clampNs(ns: number, session: Interval | null): number {
  const v = Math.round(ns);
  if (!session) return v;
  return Math.min(Math.max(v, session.t0_ns), session.t1_ns);
}

/** The window w inside the session and at least MIN_WINDOW_NS wide (unless the session is not). */
export function clampWindow(w: Interval, session: Interval | null): Interval {
  let t0 = Math.round(Math.min(w.t0_ns, w.t1_ns));
  let t1 = Math.round(Math.max(w.t0_ns, w.t1_ns));
  if (t1 - t0 < MIN_WINDOW_NS) {
    const mid = t0 + (t1 - t0) / 2;
    t0 = Math.round(mid - MIN_WINDOW_NS / 2);
    t1 = t0 + MIN_WINDOW_NS;
  }
  if (!session) return { t0_ns: t0, t1_ns: t1 };
  const width = t1 - t0;
  if (width >= session.t1_ns - session.t0_ns) return { ...session };
  if (t0 < session.t0_ns) return { t0_ns: session.t0_ns, t1_ns: session.t0_ns + width };
  if (t1 > session.t1_ns) return { t0_ns: session.t1_ns - width, t1_ns: session.t1_ns };
  return { t0_ns: t0, t1_ns: t1 };
}

export const useTimeStore = create<TimeState>()((set, get) => ({
  session: null,
  window: null,
  playheadNs: null,
  playing: false,
  speed: 1,
  hoverNs: null,
  utc: readUtc(),
  timeMode: readMode(),
  init(session, window, playheadNs) {
    set({
      session: { ...session },
      window: window ? clampWindow(window, session) : { ...session },
      playheadNs:
        playheadNs === undefined || playheadNs === null ? null : clampNs(playheadNs, session),
      playing: false,
      hoverNs: null,
    });
  },
  setWindow(w) {
    set({ window: clampWindow(w, get().session) });
  },
  resetWindow() {
    const { session } = get();
    if (session) set({ window: { ...session } });
  },
  setPlayhead(ns) {
    set({ playheadNs: clampNs(ns, get().session) });
  },
  play() {
    const { playheadNs, window } = get();
    set({ playing: true, playheadNs: playheadNs ?? window?.t0_ns ?? null });
  },
  pause() {
    set({ playing: false });
  },
  togglePlay() {
    if (get().playing) get().pause();
    else get().play();
  },
  setSpeed(speed) {
    set({ speed });
  },
  step(dir) {
    const { window, playheadNs, session } = get();
    if (!window) return;
    const size = Math.max(MIN_WINDOW_NS, (window.t1_ns - window.t0_ns) / 100);
    const from = playheadNs ?? window.t0_ns;
    set({ playheadNs: clampNs(from + dir * size, session) });
  },
  setHover(ns) {
    set({ hoverNs: ns });
  },
  setUtc(utc) {
    writeUtc(utc);
    set({ utc });
  },
  setTimeMode(timeMode) {
    writeMode(timeMode);
    set({ timeMode });
  },
}));
