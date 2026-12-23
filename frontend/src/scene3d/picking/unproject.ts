// The ray of a point of the picture, from the view projection matrix of the camera.
import type { Vec3 } from "../protocol";

type Vec4 = [number, number, number, number];

/** The solution of m * x = v by Gaussian elimination; m is given by its columns. */
function solve(columns: ArrayLike<number>[], v: Vec4): Vec4 {
  const rows = [0, 1, 2, 3].map((r) => [...columns.map((column) => column[r]!), v[r]!]);
  for (let col = 0; col < 4; col++) {
    let pivot = col;
    for (let r = col + 1; r < 4; r++) {
      if (Math.abs(rows[r]![col]!) > Math.abs(rows[pivot]![col]!)) pivot = r;
    }
    [rows[col], rows[pivot]] = [rows[pivot]!, rows[col]!];
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const factor = rows[r]![col]! / rows[col]![col]!;
      rows[r] = rows[r]!.map((value, i) => value - factor * rows[col]![i]!);
    }
  }
  return rows.map((row, i) => row[4]! / row[i]!) as Vec4;
}

/**
 * The ray through the point `ndc` (-1 to 1, y up) for a column major 4 x 4 view projection matrix
 * with a depth of 0 to 1. It starts on the near plane; `dir` is a unit vector.
 */
export function unprojectRay(
  viewProj: ArrayLike<number>[],
  [x, y]: [number, number],
): { origin: Vec3; dir: Vec3 } {
  // the second point is not the far plane, where single precision matrices are inaccurate
  const [origin, beyond] = [0, 0.5].map((depth) => {
    const p = solve(viewProj, [x, y, depth, 1]);
    return [p[0] / p[3], p[1] / p[3], p[2] / p[3]] as Vec3;
  }) as [Vec3, Vec3];
  const along = beyond.map((c, i) => c - origin[i]!);
  const length = Math.hypot(...along);
  return { origin, dir: along.map((c) => c / length) as Vec3 };
}
