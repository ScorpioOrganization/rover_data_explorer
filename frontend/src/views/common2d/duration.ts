// Short durations in seconds for the 2D views ("0.4 s", "1 min 20 s", "1 h 2 min"). Not M2.9's
// formatDuration(ns) ("1:02:03") and not model/time.ts formatSeconds(ns, startNs).
import type { TFunction } from "i18next";

/**
 * Seconds below 10 show one decimal when needed, below a minute whole seconds, then minutes with
 * seconds, then hours with minutes (the seconds are dropped). Zero parts are left out. A value
 * that is not a positive finite number reads "0 s".
 */
export function formatDurationS(seconds: number, t: TFunction): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  if (s < 10) return t("common2d.duration.s", { value: Number(s.toFixed(1)) });
  if (s < 59.5) return t("common2d.duration.s", { value: Math.round(s) });
  const total = Math.round(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h > 0) {
    return m > 0 ? t("common2d.duration.h_min", { h, m }) : t("common2d.duration.h", { h });
  }
  return sec > 0 ? t("common2d.duration.min_s", { m, s: sec }) : t("common2d.duration.min", { m });
}
