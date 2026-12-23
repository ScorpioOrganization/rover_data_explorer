// Thinning of a path for the renderer.

/**
 * The strips of a path: a null position starts a new one. More than `cap` (at least 2) points are
 * thinned uniformly over all strips; the first and the last point of the path stay.
 */
export function thinPath<T>(points: readonly (T | null)[], cap: number): T[][] {
  const kept: { point: T; strip: number }[] = [];
  let strip = 0;
  for (const point of points) {
    if (point === null) strip++;
    else kept.push({ point, strip });
  }
  const step = kept.length > cap ? (kept.length - 1) / (cap - 1) : 1;
  const out: T[][] = [];
  let last = -1;
  for (let i = 0; i < Math.min(kept.length, cap); i++) {
    const picked = kept[Math.round(i * step)];
    if (!picked) continue;
    if (picked.strip !== last) out.push([]);
    last = picked.strip;
    out.at(-1)?.push(picked.point);
  }
  return out;
}
