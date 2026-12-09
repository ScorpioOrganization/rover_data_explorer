// The row of a table nearest a time (the row marked at the playhead).

/**
 * The position in `order` of the shown row whose time is nearest `target`; a tie takes the
 * earlier position. `times[i]` is the time of result row `i` and `order` lists the result rows
 * shown, in display order. `sorted` says how the shown rows run in time: 1 ascending, -1
 * descending (binary search), 0 any other order (one scan). Null when no row is shown.
 */
export function nearestRow(
  times: Float64Array,
  order: ArrayLike<number>,
  target: number,
  sorted: 1 | -1 | 0,
): number | null {
  const n = order.length;
  if (n === 0) return null;
  const at = (k: number) => times[order[k] as number] as number;
  if (sorted === 0) {
    let best = -1;
    let bestD = Infinity;
    for (let k = 0; k < n; k++) {
      const d = Math.abs(at(k) - target);
      if (d < bestD) {
        best = k;
        bestD = d;
      }
    }
    return best < 0 ? null : best;
  }
  // first position whose time is at or past the target in display order
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const past = sorted === 1 ? at(mid) >= target : at(mid) <= target;
    if (past) hi = mid;
    else lo = mid + 1;
  }
  if (lo === 0) return 0;
  if (lo === n) return n - 1;
  return Math.abs(at(lo - 1) - target) <= Math.abs(at(lo) - target) ? lo - 1 : lo;
}
