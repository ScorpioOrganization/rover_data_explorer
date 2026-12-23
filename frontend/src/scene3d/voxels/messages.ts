// What the page and the voxel module of the render worker (worker/voxelModule.ts) tell each other,
// as payloads of { type: "module", name: VOXEL_MODULE }.
import type { VoxelInfo } from "../../model/generated/VoxelInfo";
import type { Vec3 } from "../protocol";
import type { CropBox } from "./lod";

export const VOXEL_MODULE = "voxels";

export type ColorMode = "height" | "time";

/** The map to draw. */
export interface VoxelShow {
  type: "show";
  /** ns; null for the map at the end of the session. */
  tNs: number | null;
  /** The time moves on by itself: the map follows with deltas. */
  playing: boolean;
  colorMode: ColorMode;
  /** What the crop box follows, in the renderer's world. */
  center: Vec3;
  /** Edge of the crop box in meters, 0 for none. */
  cropEdgeM: number;
}

export type VoxelRequest =
  /** The voxel stream the next "show" is about; what was drawn is cleared. */
  | { type: "source"; sessionKey: string; entry: string; info: VoxelInfo }
  | VoxelShow
  /** No voxels any more. */
  | { type: "hide" };

export type VoxelStatus =
  | { state: "loading" }
  /**
   * tNs: the time of the map that is drawn; isCurrent: it is the asked one, else that one is still
   * on its way; crop: the full detail box, null without one; isPartial: the box is left out because
   * it did not fit.
   */
  | {
      state: "shown";
      tNs: number | null;
      lod: number;
      crop: CropBox | null;
      isPartial: boolean;
      isCurrent: boolean;
    }
  /**
   * No map can be trusted at this time (409 voxels_invalid, docs/api.md), so nothing is drawn. The
   * stretch is half open; t1Ns is null after the last voxel message (reason "no_data").
   */
  | { state: "invalid"; reason: string; t0Ns: number; t1Ns: number | null }
  /**
   * code: of the API error, or "too_large" for a map no request gets, or "no_level" when a stretch
   * of another resolution may lack the coarse levels. mapNs: the time of the older map that is
   * still drawn, null without one.
   */
  | { state: "failed"; code: string; mapNs: number | null };
