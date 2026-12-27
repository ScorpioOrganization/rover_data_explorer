// What the 3D view needs of the URDF in public/robot/ beyond what r3v-renderer reads.
import type { Vec3 } from "../protocol";
import type { UrdfMaterial } from "../worker/rendererApi";

/** Where the robot model is served. */
export const ROBOT_BASE = "/robot/";
export const URDF_URL = `${ROBOT_BASE}rover.urdf`;

/**
 * The URL of a mesh named in the URDF. Only names relative to it and below it are taken; anything
 * else throws.
 */
export function meshUrl(filename: string): string {
  const parts = filename.split("/");
  if (/[\\:]/.test(filename) || parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new Error(`not a mesh below ${ROBOT_BASE}: ${filename}`);
  }
  return ROBOT_BASE + parts.map(encodeURIComponent).join("/");
}

/** sRGB, as URDF colours are meant, to the linear RGB of set_asset_color. */
export function linearColor(rgb: readonly number[]): Vec3 {
  const linear = (c: number) => {
    const s = Math.min(1, Math.max(0, c));
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [linear(rgb[0] ?? 0), linear(rgb[1] ?? 0), linear(rgb[2] ?? 0)];
}

/** Of a part without a material, sRGB. */
const DEFAULT_COLOR: Vec3 = [0.7, 0.7, 0.7];

/** The linear colour of a visual: its own, else that of the robot's material of its name. */
export function visualColor(material: UrdfMaterial | null, named: UrdfMaterial[]): Vec3 {
  const color = material?.color ?? named.find((m) => m.name === material?.name)?.color;
  return linearColor(color?.rgba ?? DEFAULT_COLOR);
}

/** The names of the links of a URDF; none for a text that is not one. */
export function linkNames(xml: string): string[] {
  const document = new DOMParser().parseFromString(xml, "application/xml");
  return [...document.querySelectorAll("robot > link")].flatMap(
    (link) => link.getAttribute("name") ?? [],
  );
}
