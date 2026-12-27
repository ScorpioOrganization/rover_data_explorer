// What the page and the voxel module of the render worker (worker/voxelModule.ts) tell each other,
// as payloads of { type: "module", name: VOXEL_MODULE }.
import type { VoxelInfo } from "../../model/generated/VoxelInfo";
import type { Vec3 } from "../protocol";
import type { CropBox, VoxelDetail } from "./lod";

export const VOXEL_MODULE = "voxels";

export type ColorMode = "height" | "distance" | "time";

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
  /** How much of the map is downsampled. */
  detail: VoxelDetail;
  /** Compare mode: the map of the end of the session lies translucent over the one of tNs. */
  compareFinal: boolean;
}

export type VoxelRequest =
  /** The voxel stream the next "show" is about; what was drawn is cleared. */
  | { type: "source"; sessionKey: string; entry: string; info: VoxelInfo }
  | VoxelShow
  /** Asks for the voxel at a point of the picture, ndc from -1 to 1, y up; answered "picked". */
  | { type: "pick"; id: number; ndc: [number, number] }
  /** No voxels any more. */
  | { type: "hide" };

/** A voxel of the drawn map. */
export interface PickedVoxel {
  /** Its centre in the renderer's world, meters. */
  center: Vec3;
  /** Voxel edge in meters, of the level that is drawn there. */
  resolution: number;
  /** That level, for /probe. */
  lod: number;
  /** The exact time of the drawn map, for /probe. */
  atNs: bigint;
  /** The same as the page asked for it; null for the map at the end of the session. */
  mapNs: number | null;
  /** The number of the drawn map, as in the status. */
  map: number;
}

/** The answer to "pick"; hit is null when no voxel is there. */
export interface VoxelPicked {
  type: "picked";
  id: number;
  hit: PickedVoxel | null;
}

/** Why compare mode is off although it was asked for; null when that no longer holds. */
export interface VoxelCompare {
  type: "compare";
  /** "too_large", "invalid" (the final map is incomplete) or the code of an API error. */
  problem: string | null;
}

export type VoxelStatus =
  | { state: "loading" }
  /**
   * tNs: the time of the map that is drawn; isCurrent: it is the asked one, else that one is still
   * on its way; crop: the full detail box, null without one; isPartial: the box is left out because
   * it did not fit.
   */
  | {
      state: "shown";
      /** The number of the drawn map: another one after every change of it. */
      map: number;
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
   * code: of the API error, "unknown" for any other one, or "too_large" for a map no request gets,
   * or "no_level" when a stretch of another resolution may lack the coarse levels. mapNs: the time
   * of the older map that is still drawn, null without one; map: its number.
   */
  | { state: "failed"; code: string; mapNs: number | null; map?: number };
