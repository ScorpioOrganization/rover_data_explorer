// The goals of the 3D scene: one batch of markers, an arrow on each goal pointing where the goal
// heads.
import type { SceneGoal } from "../../model/generated/SceneGoal";
import type { Vec3 } from "../protocol";
import { poseInWorld } from "../robot/transform";
import type { MarkersDescription, Pose, Renderer } from "../worker/rendererApi";
import { FLAT_COLOR } from "./strips";

const ARROW_M = 1;
/** Half the width of the arrow's head: its centre this high, the arrow rests on the goal. */
const LIFT_M = 0.2;
const IDENTITY: Pose = { linear: [0, 0, 0], rotational: [0, 0, 0, 1] };

/** A goal in the world, turned to its heading. */
function poseOf({ x, y, z, yaw }: SceneGoal): Pose {
  const half = Number.isFinite(yaw) ? yaw / 2 : 0;
  return poseInWorld(
    {
      linear: [x, y, (Number.isFinite(z) ? z : 0) + LIFT_M],
      rotational: [0, 0, Math.sin(half), Math.cos(half)],
    },
    IDENTITY,
  );
}

export class GoalMarkers {
  private id: number | null = null;

  constructor(private readonly renderer: Renderer) {}

  /**
   * Shows these goals and no others, each in the colour of its topic. All need a finite x and y:
   * the renderer refuses a whole batch for one position that is no number.
   */
  draw(goals: readonly SceneGoal[], colors: Readonly<Record<string, Vec3>>): void {
    if (goals.length === 0) {
      if (this.id !== null) this.renderer.remove_markers(this.id);
      this.id = null;
      return;
    }
    const poses = goals.map(poseOf);
    const description: MarkersDescription = {
      shape: "arrow",
      positions: poses.map((p) => p.linear),
      orientations: poses.map((p) => p.rotational),
      scales: [ARROW_M],
      colors: goals.map((g) => colors[g.entry] ?? FLAT_COLOR),
    };
    if (this.id === null) this.id = this.renderer.create_markers(description);
    else this.renderer.update_markers(this.id, description);
  }
}
