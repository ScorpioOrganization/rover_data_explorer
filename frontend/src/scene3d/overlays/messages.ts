// What the page and the overlay module of the render worker (worker/overlayModule.ts) tell each
// other, as payloads of { type: "module", name: OVERLAY_MODULE }.
import type { Vec3 } from "../protocol";

export const OVERLAY_MODULE = "overlay";

/** sRGB, by topic; a topic with several lists of positions has one colour for each. */
export interface OverlayColors {
  goals: Record<string, Vec3>;
  paths: Record<string, Vec3[]>;
}

export type OverlayRequest =
  /** The data the next "show" is about; nothing is drawn until then. */
  | {
      type: "source";
      sessionKey: string;
      /** The topic of the robot; null when the session has none, and then there is no path. */
      poseEntry: string | null;
      /** The field of the Color shelf, "@time" included; null for one colour. */
      color: string | null;
      /** The whole session, the end included. */
      window: { t0_ns: number; t1_ns: number };
      colors: OverlayColors;
    }
  /** tNs: the playhead, null without one. */
  | {
      type: "show";
      tNs: number | null;
      playing: boolean;
      /** The driven and the planned paths. */
      showPath: boolean;
      /** The goals. */
      showMarkers: boolean;
    }
  | { type: "hide" };

/** What is in the picture. */
export interface OverlayStatus {
  /** Points of the driven path. */
  path: number;
  /** Lines of planned paths. */
  paths: number;
  goals: number;
  /** The time of the goals and planned paths, null when none of any time are there. */
  tNs: number | null;
  /** Something that was asked for is still on its way. */
  loading: boolean;
  /** The error code of a request that failed. */
  failed: string | null;
}
