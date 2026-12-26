// Where a voxel stream has a map: the validity intervals of GET voxels info and of the
// voxel_validity timeline events (docs/api.md, "Voxel endpoints"). Used by the render worker, the
// banner of the 3D view and the timeline lane.
import { i18nKey } from "../../i18n/keys";

/** A half open stretch [t0_ns, t1_ns); reason is null exactly when it is valid. */
export interface ValiditySpan {
  t0_ns: number;
  t1_ns: number;
  valid: boolean;
  reason: string | null;
}

/** A stretch without a map; t1Ns is null after the last voxel message. */
export interface Gap {
  reason: string;
  t0Ns: number;
  t1Ns: number | null;
}

/** How far inside a valid interval the nearest valid time lies: more than the step of a double. */
const INSIDE_NS = 1000;

/** The texts of the reasons (docs/api.md). */
export const REASON_KEYS: Partial<Record<string, string>> = {
  no_initial_full: i18nKey.t("scene3d.incomplete.reason.no_initial_full"),
  sequence_gap: i18nKey.t("scene3d.incomplete.reason.sequence_gap"),
  new_session: i18nKey.t("scene3d.incomplete.reason.new_session"),
  resolution_mismatch: i18nKey.t("scene3d.incomplete.reason.resolution_mismatch"),
  decode_error: i18nKey.t("scene3d.incomplete.reason.decode_error"),
  map_too_large: i18nKey.t("scene3d.incomplete.reason.map_too_large"),
  no_data: i18nKey.t("scene3d.incomplete.reason.no_data"),
};

/**
 * Why there is no map at `t`, as the server says it; null when there is one, and without intervals
 * (nothing is known then). The end of the last interval counts as inside it: the time of the last
 * voxel message is not exact as a number.
 */
export function gapAt(spans: readonly ValiditySpan[], t: number): Gap | null {
  const last = spans.at(-1);
  if (!last) return null;
  const at = spans.find((s) => s.t0_ns <= t && t < s.t1_ns) ?? (t === last.t1_ns ? last : null);
  if (at) {
    if (at.valid) return null;
    return { reason: at.reason ?? "no_data", t0Ns: at.t0_ns, t1Ns: at.t1_ns };
  }
  if (t > last.t1_ns) return { reason: "no_data", t0Ns: last.t1_ns, t1Ns: null };
  const first = spans.find((s) => s.valid) ?? last;
  return { reason: "no_initial_full", t0Ns: 0, t1Ns: first.valid ? first.t0_ns : first.t1_ns };
}

/** The time with a map that is closest to `t`; null when there is none. */
export function nearestValidTime(spans: readonly ValiditySpan[], t: number): number | null {
  let best: number | null = null;
  for (const { t0_ns, t1_ns, valid } of spans) {
    if (!valid) continue;
    const inside = Math.min(INSIDE_NS, (t1_ns - t0_ns) / 2);
    const near = Math.min(Math.max(t, t0_ns + inside), t1_ns - inside);
    if (best === null || Math.abs(near - t) < Math.abs(best - t)) best = near;
  }
  return best;
}
