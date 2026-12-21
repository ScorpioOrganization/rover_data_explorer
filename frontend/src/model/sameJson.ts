/**
 * Equal JSON values; a key with the value undefined counts as missing, as in JSON. Numbers may
 * differ by the share `tolerance` of the larger one (0: not at all).
 */
export function sameJson(a: unknown, b: unknown, tolerance = 0): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= tolerance * Math.max(Math.abs(a), Math.abs(b));
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) =>
    sameJson(x[k], y[k], tolerance),
  );
}
