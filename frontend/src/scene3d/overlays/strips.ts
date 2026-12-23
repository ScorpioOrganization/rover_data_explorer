// The line strips of the 3D scene: the driven path and the planned paths.
import type { Table } from "apache-arrow";
import type { ScenePath } from "../../model/generated/ScenePath";
import { numCol } from "../../views/common2d/arrow";
import { viridis } from "../colors";
import { SCENE3D_SETTINGS as SETTINGS } from "../config";
import type { Vec3 } from "../protocol";
import { rosToWorld } from "../robot/transform";
import type { LineDescription, Renderer } from "../worker/rendererApi";
import type { OverlayColors } from "./messages";
import { thinPath } from "./thin";

/** The driven path without a field on the Color shelf, sRGB. */
export const FLAT_COLOR: Vec3 = [0.95, 0.95, 0.95];
/** A pose without a value of the field, sRGB. */
export const GRAY: Vec3 = [0.5, 0.5, 0.5];
const DRIVEN_WIDTH_PX = 3;
const PLANNED_WIDTH_PX = 2;
/** The paths lie on the ground, so the voxels of the floor would hide them. */
const DEPTH_TEST = false;

const isNumber = (v: number | null): v is number => v !== null && Number.isFinite(v);

/** One colour per value through viridis over the range of the values; one colour without any. */
export function pathColors(values: readonly (number | null)[] | null): Vec3[] {
  if (!values) return [FLAT_COLOR];
  let [min, max] = [Infinity, -Infinity];
  for (const v of values) {
    if (!isNumber(v)) continue;
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  return values.map((v) => (isNumber(v) ? viridis((v - min) / (max - min || 1)) : GRAY));
}

const line = (points: Vec3[], colors: Vec3[], width_px: number): LineDescription => ({
  points,
  colors,
  width_px,
  depth_test: DEPTH_TEST,
});

/**
 * The driven path from the track of GET .../scene/pose, broken where its segment changes. `color`
 * is the column it is coloured by, null for one colour.
 */
export function drivenLines(track: Table, color: "c" | "t_ns" | null): LineDescription[] {
  const [x, y, z, segment] = ["x", "y", "z", "segment"].map((name) => numCol(track, name));
  const colors = pathColors(color && numCol(track, color));
  const points: ({ at: Vec3; color: Vec3 | undefined } | null)[] = [];
  for (let i = 0; i < track.numRows; i++) {
    if (i > 0 && segment?.[i] !== segment?.[i - 1]) points.push(null);
    const [px, py, pz] = [x?.[i] ?? null, y?.[i] ?? null, z?.[i] ?? null];
    points.push(
      isNumber(px) && isNumber(py)
        ? { at: rosToWorld([px, py, isNumber(pz) ? pz : 0]), color: colors[i] }
        : null,
    );
  }
  return thinPath(points, SETTINGS.maxPathPoints)
    .filter((strip) => strip.length > 1)
    .map((strip) =>
      line(
        strip.map((p) => p.at),
        color ? strip.map((p) => p.color ?? GRAY) : colors,
        DRIVEN_WIDTH_PX,
      ),
    );
}

/** The planned paths, each in the colour of its topic. */
export function plannedLines(
  paths: readonly ScenePath[],
  colors: OverlayColors["paths"],
): LineDescription[] {
  const seen = new Map<string, number>();
  return paths.flatMap((path) => {
    const nth = seen.get(path.entry) ?? 0;
    seen.set(path.entry, nth + 1);
    const points = path.points.map((p) => (p.every(Number.isFinite) ? rosToWorld(p) : null));
    const color = colors[path.entry]?.[nth] ?? FLAT_COLOR;
    return thinPath(points, SETTINGS.maxPathPoints)
      .filter((strip) => strip.length > 1)
      .map((strip) => line(strip, [color], PLANNED_WIDTH_PX));
  });
}

/** Line strips of the renderer that are updated in place. */
export class Strips {
  private ids: number[] = [];
  private drawn: readonly LineDescription[] | null = null;

  constructor(private readonly renderer: Renderer) {}

  /** The same list again is not uploaded again. */
  draw(lines: readonly LineDescription[]): void {
    if (lines === this.drawn) return;
    this.drawn = lines;
    this.ids.splice(lines.length).forEach((id) => this.renderer.remove_line_strip(id));
    lines.forEach((description, i) => {
      const id = this.ids[i];
      if (id === undefined) this.ids.push(this.renderer.create_line_strip(description));
      else this.renderer.update_line_strip(id, description);
    });
  }
}
