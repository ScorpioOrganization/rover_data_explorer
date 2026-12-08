// Playback: while the time store plays, the playhead moves by speed times the real time elapsed.
import { useEffect } from "react";
import { useTimeStore } from "../app/stores/timeStore";

/**
 * Runs playback with requestAnimationFrame while `useTimeStore.playing`: every frame moves the
 * playhead by `speed * elapsed real time` (speed and playhead read per frame, so a speed change or
 * a dragged playhead apply at once). When the playhead passes the window end, the window pages
 * forward by its width until it holds the playhead; at the session end playback pauses. Used
 * once, by the timeline.
 */
export function usePlayback(): void {
  const playing = useTimeStore((s) => s.playing);
  useEffect(() => {
    if (!playing) return;
    let last: number | null = null;
    let id = requestAnimationFrame(tick);

    function tick(now: number) {
      const prev = last;
      last = now;
      if (prev !== null && advance(now - prev)) return;
      id = requestAnimationFrame(tick);
    }

    return () => cancelAnimationFrame(id);
  }, [playing]);
}

/** Moves the playhead by `elapsedMs` of real time; true when playback stopped. */
function advance(elapsedMs: number): boolean {
  const s = useTimeStore.getState();
  if (!s.playing || !s.session) return true;
  const from = s.playheadNs ?? s.window?.t0_ns ?? s.session.t0_ns;
  const next = from + Math.max(0, elapsedMs) * 1e6 * s.speed;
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
