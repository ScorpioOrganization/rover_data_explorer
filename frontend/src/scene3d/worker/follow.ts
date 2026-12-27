// How the scene modules tell whether what they draw, or work on, is for the time the page asks for.
import { SCENE3D_SETTINGS as SETTINGS } from "../config";

const NS_PER_S = 1e9;

/** What a "show" request says about time. */
interface Asked {
  tNs: number | null;
  playing: boolean;
}

/** Whether something of `tNs` is of the asked time; while playing it may be a moment behind. */
export function isTimeOf(tNs: number | null, { tNs: asked, playing }: Asked): boolean {
  if (tNs === asked) return true;
  if (tNs === null || asked === null || !playing) return false;
  return asked > tNs && asked - tNs <= SETTINGS.playbackLagS * NS_PER_S;
}

/**
 * Whether work begun for `before` is on the way to `next` too: the same time, or still playing
 * forward. After a pause only the paused time will do.
 */
export function goesOn(before: Asked, next: Asked): boolean {
  if (before.tNs === next.tNs) return true;
  if (before.tNs === null || next.tNs === null) return false;
  return next.playing && next.tNs > before.tNs;
}

/** Drops what stays in the picture for too long after another time was asked for. */
export class StaleTimer {
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly drop: () => void) {}

  /** To be called after every change of what is drawn or asked for. */
  watch(isStale: boolean, delayMs: number = SETTINGS.staleNoteDelayMs): void {
    if (!isStale) this.restart();
    else {
      this.timer ??= setTimeout(() => {
        this.timer = undefined;
        this.drop();
      }, delayMs);
    }
  }

  /** Ends the running wait: what is drawn was just replaced, or is current. */
  restart(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
