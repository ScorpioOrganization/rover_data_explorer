// The goals of the 3D scene: a sphere on the goal and a flag pole up from it, one mesh instance
// each. Instances of goals that are gone are hidden and used again.
import type { SceneGoal } from "../../model/generated/SceneGoal";
import type { Vec3 } from "../protocol";
import { poseInWorld } from "../robot/transform";
import { linearColor } from "../robot/urdf";
import type { Pose, RendererApi, UrdfGeometry } from "../worker/rendererApi";
import { FLAT_COLOR } from "./strips";

const POLE_M = 1.5;
/** The parts of a goal and where each lies on it, Z up. */
const PARTS: { geometry: UrdfGeometry; lift: number }[] = [
  { geometry: { type: "sphere", radius: 0.15 }, lift: 0 },
  { geometry: { type: "cylinder", radius: 0.02, length: POLE_M }, lift: POLE_M / 2 },
];
const UPRIGHT: Pose["rotational"] = [0, 0, 0, 1];

export class GoalMarkers {
  /** The instances of each place in the list of goals, one per part. */
  private readonly pool: number[][] = [];

  constructor(private readonly api: RendererApi) {}

  /** Shows these goals and no others, each in the colour of its topic. */
  draw(goals: readonly SceneGoal[], colors: Readonly<Record<string, Vec3>>): void {
    const { renderer } = this.api;
    goals.forEach((goal, i) => {
      const ids = (this.pool[i] ??= PARTS.map(({ geometry }) => this.upload(geometry)));
      const color = linearColor(colors[goal.entry] ?? FLAT_COLOR);
      const at: Pose = {
        linear: [goal.x, goal.y, Number.isFinite(goal.z) ? goal.z : 0],
        rotational: UPRIGHT,
      };
      ids.forEach((id, part) => {
        const lift = PARTS[part]?.lift ?? 0;
        renderer.set_asset_transform(
          id,
          poseInWorld(at, { linear: [0, 0, lift], rotational: UPRIGHT }),
        );
        renderer.set_asset_color(id, color);
        renderer.set_asset_visibility(id, true);
      });
    });
    this.pool
      .slice(goals.length)
      .forEach((ids) => ids.forEach((id) => renderer.set_asset_visibility(id, false)));
  }

  private upload(geometry: UrdfGeometry): number {
    const { r3v, renderer } = this.api;
    const mesh = r3v.Mesh.from_geometry(geometry);
    try {
      const [id] = renderer.upload_asset(mesh, 1);
      if (id === undefined) throw new Error("no instance of a goal marker");
      return id;
    } finally {
      mesh.free();
    }
  }
}
