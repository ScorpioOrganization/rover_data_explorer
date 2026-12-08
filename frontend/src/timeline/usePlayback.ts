// Playback: while the time store plays, the playhead moves by speed times the real time elapsed.
import { useEffect } from "react";
import { useTimeStore } from "../app/stores/timeStore";

/**
 * Most real time one frame counts, in ms. After a hidden tab (no frames) playback goes on from
 * where it was instead of jumping by the hidden time times the speed.
 */
const MAX_FRAME_MS = 250;

/**
 * Runs playback with requestAnimationFrame while `useTimeStore.playing`: every frame moves the
 * playhead by `speed * elapsed real time` (speed and playhead read per frame, so a speed change or
 * a dragged playhead apply at once). When the playhead passes the window end, the window pages
 * forward by its width until it holds the playhead; at the session end playback pauses. Play
 * with the playhead at the session end starts again from the window start. A frame counts at most
 * MAX_FRAME_MS. Used once, by the timeline.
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
  if (!s.playing) return true;
  if (!s.session) {
    s.pause();
    return true;
  }
  const from = s.playheadNs ?? s.window?.t0_ns ?? s.session.t0_ns;
  const next = from + Math.min(MAX_FRAME_MS, Math.max(0, elapsedMs)) * 1e6 * s.speed;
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
