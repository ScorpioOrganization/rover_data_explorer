// The compare mode of the voxel map: the map of the end of the session as a translucent layer over
// the one of the playhead. It is fetched once. The layers share one vertex buffer and the map of
// the playhead comes first: when the two do not fit, this one is given up.
import { ApiError, type VoxelState, type VoxelStateRequest } from "../../data/api";
import type { VoxelInfo } from "../../model/generated/VoxelInfo";
import { SCENE3D_SETTINGS as SETTINGS } from "../config";
import { planLod } from "../voxels/lod";
import type { VoxelCompare } from "../voxels/messages";
import { Refused } from "./layers";
import type { RendererApi } from "./rendererApi";

/** After the two levels of the map and the time buckets. */
const LAYER = 2 + SETTINGS.timeBuckets;

type Fetch = (request: VoxelStateRequest, signal: AbortSignal) => Promise<VoxelState>;

export class CompareLayer {
  private work: AbortController | null = null;
  private isUploaded = false;
  /** There is a map of the playhead to lie over. */
  private isSeen = false;
  /** Why compare mode is off, until it is turned off and on again. */
  private problem: string | null = null;
  /** The smallest voxel edge the map was asked for with. */
  private minEdge = 0;

  constructor(private readonly api: RendererApi) {}

  /** Fetches and draws the final map, unless that was done or failed before. */
  start(info: VoxelInfo, state: Fetch, minEdge: number): void {
    if (minEdge !== this.minEdge) {
      // another detail: another final map, which may fit where the last one did not
      this.stop();
      this.minEdge = minEdge;
    }
    if (this.work || this.isUploaded || this.problem !== null) return;
    const work = new AbortController();
    this.work = work;
    this.load(info, state, work.signal).then(
      () => {
        if (!work.signal.aborted) this.work = null;
      },
      (e: unknown) => {
        if (work.signal.aborted) return;
        this.work = null;
        if (e instanceof ApiError) {
          this.giveUpFor(e.code === "voxels_invalid" ? "invalid" : e.code);
        } else if (e instanceof Refused) {
          this.giveUpFor("too_large");
        } else {
          this.giveUpFor("request_failed");
          this.api.report(e);
        }
        this.api.invalidate();
      },
    );
  }

  /** Compare mode is over: nothing of it stays. */
  stop(): void {
    this.drop();
    if (this.problem === null) return;
    this.problem = null;
    this.tell();
  }

  /** Shows the layer only beside a map of the playhead: alone it would pass for that. */
  show(isSeen: boolean): void {
    if (isSeen === this.isSeen) return;
    this.isSeen = isSeen;
    if (this.isUploaded) this.api.layers.setVisible(LAYER, isSeen);
  }

  /** Makes room for the map of the playhead; false when there is nothing to give. */
  giveUp(): boolean {
    if (!this.isUploaded) return false;
    this.giveUpFor("too_large");
    return true;
  }

  private giveUpFor(problem: string): void {
    this.drop();
    this.problem = problem;
    this.tell();
  }

  private drop(): void {
    this.work?.abort();
    this.work = null;
    if (!this.isUploaded) return;
    this.isUploaded = false;
    this.api.layers.clear(LAYER);
    this.api.invalidate();
  }

  /** The finest level of the whole area that keeps to the budget of the coarse map. */
  private async load(info: VoxelInfo, state: Fetch, signal: AbortSignal): Promise<void> {
    const { levels, voxels_per_level } = info;
    const budget = SETTINGS.coarseBudgetVoxels;
    let lod = planLod({
      levels,
      voxelsPerLevel: voxels_per_level,
      crop: null,
      budgets: { coarse: budget, detail: 0 },
      minEdge: this.minEdge,
    }).coarse.lod;
    for (; ; lod++) {
      const isLast = lod >= levels.length - 1;
      let map: VoxelState;
      try {
        map = await state({ t: "final", lod }, signal);
      } catch (e) {
        // too large to be sent, or a level that map does not have
        if (!(e instanceof ApiError) || e.code !== "invalid_request") throw e;
        if (isLast) throw new Refused("layer_too_large", "no level of the final map");
        continue;
      }
      if (signal.aborted) return;
      // there is no coarser level than the last one
      if (map.voxels > budget && !isLast) continue;
      const { full, resolution } = map;
      this.api.layers.replace(LAYER, full, resolution, null, this.isSeen, SETTINGS.compareOpacity);
      this.isUploaded = true;
      this.api.invalidate();
      return;
    }
  }

  private tell(): void {
    this.api.send({ type: "compare", problem: this.problem } satisfies VoxelCompare);
  }
}
