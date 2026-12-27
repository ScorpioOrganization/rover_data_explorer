// What the page and the robot module of the render worker (worker/robotModule.ts) tell each other,
// as payloads of { type: "module", name: ROBOT_MODULE }.
import type { Vec3 } from "../protocol";

export const ROBOT_MODULE = "robot";

export type RobotRequest =
  /** The topics the next "show" is about; the robot is hidden until then. */
  | {
      type: "source";
      sessionKey: string;
      poseEntry: string;
      jointEntry: string | null;
      /** The whole session, the end included. */
      window: { t0_ns: number; t1_ns: number };
      /** How long a pose holds, as on Map 2D; null for no limit. */
      holdNs: number | null;
    }
  /**
   * tNs: the playhead, null without one; visible: the model is drawn; levelLink: the link whose
   * height the map colors start from, null when they do not follow the rover.
   */
  | {
      type: "show";
      tNs: number | null;
      playing: boolean;
      visible: boolean;
      levelLink: string | null;
    }
  | { type: "hide" };

export type RobotStatus =
  /** position: where base_footprint is drawn, in the renderer's world. */
  | { state: "shown"; tNs: number; position: Vec3 }
  /** There is no pose at this time. */
  | { state: "hidden"; tNs: number | null }
  /** The robot of this time is still on its way. */
  | { state: "loading" }
  | { state: "failed"; code: string };
