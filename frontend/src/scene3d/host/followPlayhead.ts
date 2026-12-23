// How the parts of the 3D scene follow the playhead: while it is scrubbed they ask once it rests,
// while playing at most once per step.
import { useTimeStore } from "../../app/stores/timeStore";
import { SCENE3D_SETTINGS } from "../config";

/**
 * Calls `send` now and after every change of the playhead or of playing, throttled. `send` reads
 * the time store itself. Returns the way to stop.
 */
export function followPlayhead(send: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sentAt = 0;
  const run = () => {
    timer = undefined;
    sentAt = performance.now();
    send();
  };
  run();
  const stop = useTimeStore.subscribe((now, before) => {
    if (now.playheadNs === before.playheadNs && now.playing === before.playing) return;
    if (now.playing) {
      // a step that waits already takes the playhead of its time
      if (timer !== undefined && before.playing) return;
      clearTimeout(timer);
      const wait = SCENE3D_SETTINGS.playbackStepMs - (performance.now() - sentAt);
      timer = setTimeout(run, Math.max(0, wait));
    } else {
      clearTimeout(timer);
      timer = setTimeout(run, SCENE3D_SETTINGS.scrubDebounceMs);
    }
  });
  return () => {
    stop();
    clearTimeout(timer);
  };
}
