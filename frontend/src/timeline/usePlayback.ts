// Playback: while the time store plays, the playhead moves by speed times the real time elapsed.
import { useEffect } from "react";
import { useTimeStore } from "../app/stores/timeStore";

/**
 * Most real time one frame counts, in ms. After a hidden tab (no frames) playback goes on from
 * where it was instead of jumping by the hidden time times the speed.
 */
const MAX_FRAME_MS = 250;

/**
 * Least real time between two playhead updates, in ms, during playback and while the handle is
 * dragged. Every update renders each view that follows the playhead and repaints the page; at the
 * display rate that leaves the page no time for anything else, the 3D view above all.
 */
export const PLAYBACK_UPDATE_MS = 100;

/** Whether playback waits, though the time store plays: see holdPlayback. */
let held = false;

/**
 * Makes playback wait (true) or go on (false) without pausing it, while the playhead handle is
 * dragged: the playhead then stays where the pointer puts it. Time spent waiting does not count.
 */
export function holdPlayback(hold: boolean): void {
  held = hold;
}

/**
 * Runs playback with requestAnimationFrame while `useTimeStore.playing`: at most every
 * PLAYBACK_UPDATE_MS the playhead moves by `speed * elapsed real time` (speed and playhead read
 * per update, so a speed change or a moved playhead apply with the next one). When the playhead
 * passes the window end, the window pages forward by its width until it holds the playhead; at
 * the session end playback pauses. Play with the playhead at the session end starts again from
 * the window start. A frame counts at most MAX_FRAME_MS. Used once, by the timeline.
 */
export function usePlayback(): void {
  const playing = useTimeStore((s) => s.playing);
  useEffect(() => {
    if (!playing) return;
    const start = useTimeStore.getState();
    if (start.session && start.playheadNs !== null && start.playheadNs >= start.session.t1_ns) {
      start.setPlayhead(start.window?.t0_ns ?? start.session.t0_ns);
    }
    let last: number | null = null;
    // time of the frames since the last update
    let elapsed = 0;
    let id = requestAnimationFrame(tick);

    function tick(now: number) {
      const prev = last;
      last = now;
      if (prev !== null) elapsed += Math.min(MAX_FRAME_MS, Math.max(0, now - prev));
      if (held) elapsed = 0;
      if (elapsed >= PLAYBACK_UPDATE_MS) {
        const stopped = advance(elapsed);
        elapsed = 0;
        if (stopped) return;
      }
      id = requestAnimationFrame(tick);
    }

    return () => cancelAnimationFrame(id);
  }, [playing]);
}

/** Moves the playhead by `elapsedMs` of real time; true when playback stopped. */
function advance(elapsedMs: number): boolean {
  const s = useTimeStore.getState();
  if (!s.playing) return true;
  if (!s.session) {
    s.pause();
    return true;
  }
  const from = s.playheadNs ?? s.window?.t0_ns ?? s.session.t0_ns;
  const next = from + elapsedMs * 1e6 * s.speed;
  const end = s.session.t1_ns;
  s.setPlayhead(Math.min(next, end));
  const w = s.window;
  if (w && next > w.t1_ns) {
    const width = w.t1_ns - w.t0_ns;
    if (width > 0) {
      const pages = Math.ceil((next - w.t1_ns) / width);
      s.setWindow({ t0_ns: w.t0_ns + pages * width, t1_ns: w.t1_ns + pages * width });
    }
  }
  if (next >= end) {
    s.pause();
    return true;
  }
  return false;
}
