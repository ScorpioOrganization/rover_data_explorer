// Voxels coloured by the time they were first seen: one geometry layer with one tint per bucket of
// time.
import { viridis } from "../colors";
import type { Vec3 } from "../protocol";

/** The server counts first seen seconds up to this one (docs/api.md "Voxel endpoints"). */
const MAX_SECOND = 65_535;

/** One colour per bucket, oldest first. */
export function timeBucketTints(buckets: number): Vec3[] {
  return Array.from({ length: buckets }, (_, i) => viridis(buckets > 1 ? i / (buckets - 1) : 0));
}

/** Seconds since the start of the segment, `from <= s < to`. */
export interface TimeBucket {
  from: number;
  to: number;
}

/**
 * At most `buckets` stretches of about the same length that cover a segment of `durationS`
 * seconds; a short segment has fewer, one per second.
 */
export function timeBuckets(durationS: number, buckets: number): TimeBucket[] {
  const seconds = Math.min(MAX_SECOND, Math.floor(durationS) + 1);
  const count = Math.min(buckets, seconds);
  const edge = (i: number) => Math.round((i * seconds) / count);
  return Array.from({ length: count }, (_, i) => ({ from: edge(i), to: edge(i + 1) }));
}
