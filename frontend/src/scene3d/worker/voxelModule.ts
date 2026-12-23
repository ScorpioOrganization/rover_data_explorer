// The voxel map of the 3D scene. The page says which map to draw (../voxels/messages.ts); this
// module fetches it, plans its levels of detail and keeps the geometry layers:
//   0       the coarse map of the whole area
//   1       the crop box at the recorded resolution
//   2 and up  in the colour mode "time", one per bucket of the time first seen, in place of 0 and 1
import {
  ApiError,
  fetchVoxelDeltas,
  fetchVoxelState,
  type VoxelState,
  type VoxelStateRequest,
} from "../../data/api";
import type { VoxelInfo } from "../../model/generated/VoxelInfo";
import { SCENE3D_SETTINGS as SETTINGS } from "../config";
import type { Vec3 } from "../protocol";
import { needsRefetch } from "../voxels/cropFollow";
import { timeBucketTints, timeBuckets } from "../voxels/colorModes";
import { cropBlocks, parseDeltas } from "../voxels/deltas";
import { cropAround, planLod, type CropBox, type LodPlan } from "../voxels/lod";
import type { VoxelRequest, VoxelShow, VoxelStatus } from "../voxels/messages";
import { CropOutline } from "./cropOutline";
import { Refused } from "./layers";
import type { RendererApi, SceneModule } from "./rendererApi";

const COARSE = 0;
const DETAIL = 1;
const FIRST_BUCKET = 2;
/** The crop box is halved this many times before the map is drawn without it. */
const MAX_SHRINKS = 3;
const NS_PER_S = 1e9;

interface Source {
  sessionKey: string;
  entry: string;
  info: VoxelInfo;
  /** The time of the last update of the map, once it was asked for. */
  end: bigint | null;
  /** A stretch without a map, from the last 409. */
  gap: { t0Ns: number; t1Ns: number | null } | null;
}

/** A layer that deltas can bring forward. */
interface Followed {
  id: number;
  lod: number;
  voxelSize: number;
  crop: CropBox | null;
  mode: "inside" | "outside";
  /** The time of its map. */
  at: bigint;
}

/** What the layers show. */
interface Drawn {
  show: VoxelShow;
  /** The time it was fetched for. */
  at: bigint | "final";
  /** Null for the time mode, which has no crop box and takes no deltas. */
  followed: Followed[] | null;
  crop: CropBox | null;
  edgeM: number;
  lod: number;
  /** The crop box is left out because it did not fit. */
  isPartial: boolean;
  /** performance.now() when it was fetched. */
  fetchedAt: number;
}

/** Thrown out of work whose request is out of date. */
class Aborted extends Error {}

/** The answer of `request`, unless the work was aborted meanwhile. */
async function live<T>(signal: AbortSignal, request: Promise<T>): Promise<T> {
  const answer = await request;
  if (signal.aborted) throw new Aborted();
  return answer;
}

const isTooLarge = (e: unknown) => e instanceof Refused && e.code === "layer_too_large";

export function voxelModule(api: RendererApi): SceneModule {
  const map = new VoxelMap(api);
  return { handle: (payload) => map.handle(payload as VoxelRequest) };
}

class VoxelMap {
  private source: Source | null = null;
  private want: VoxelShow | null = null;
  /** The last request that was dealt with. */
  private settled: VoxelShow | null = null;
  private drawn: Drawn | null = null;
  private work: AbortController | null = null;
  /** The edge the crop box shrank to, for the edge asked for. */
  private shrunk: { askedM: number; edgeM: number } | null = null;
  private told = "";
  private readonly outline: CropOutline;

  constructor(private readonly api: RendererApi) {
    this.outline = new CropOutline(api.renderer);
  }

  handle(request: VoxelRequest): void {
    if (request.type === "show") {
      const before = this.want;
      this.want = request;
      if (this.work && before && !goesOn(before, request)) this.stop();
      if (!this.work) this.start();
      return;
    }
    this.stop();
    this.clear();
    this.want = this.settled = this.shrunk = null;
    this.told = "";
    this.source =
      request.type === "source"
        ? {
            sessionKey: request.sessionKey,
            entry: request.entry,
            info: request.info,
            end: null,
            gap: null,
          }
        : null;
  }

  private stop(): void {
    this.work?.abort();
    this.work = null;
  }

  private start(): void {
    const { source } = this;
    if (!source) return;
    const work = new AbortController();
    this.work = work;
    this.run(source, work.signal).then(
      () => {},
      (e: unknown) => {
        if (work.signal.aborted) return;
        // what still runs beside the failed request must not touch the layers any more
        work.abort();
        this.work = this.settled = null;
        if (e instanceof ApiError) this.tell({ state: "failed", code: e.code });
        else this.api.report(e);
        this.api.invalidate();
      },
    );
  }

  /** Works until the last request is dealt with: more can come while one is worked on. */
  private async run(source: Source, signal: AbortSignal): Promise<void> {
    while (this.want && this.want !== this.settled) {
      const { want } = this;
      try {
        await this.show(source, want, signal);
      } catch (e) {
        if (signal.aborted || !(e instanceof ApiError) || e.code !== "voxels_invalid") throw e;
        const { reason, t0_ns, t1_ns } = e.details ?? {};
        const t = want.tNs ?? 0;
        this.invalid(source, String(reason), Number(t0_ns ?? t), Number(t1_ns ?? t));
      }
      this.settled = want;
    }
    this.work = null;
  }

  private async show(source: Source, want: VoxelShow, signal: AbortSignal): Promise<void> {
    const at = await this.timeOf(source, want, signal);
    if (at === null) {
      this.invalid(source, "no_data", source.info.validity.at(-1)?.t1_ns ?? 0, null);
      return;
    }
    const { gap } = source;
    const isInGap = (t: number) => gap && t >= gap.t0Ns && t < (gap.t1Ns ?? Infinity);
    if (want.tNs !== null && isInGap(want.tNs)) return;
    if (!this.isDrawn(source, want, at) && !(await this.follow(source, want, at, signal))) {
      await this.load(source, want, at, signal);
      return;
    }
    this.tellShown(want);
  }

  /**
   * The exact time to ask for; null after the last voxel message, when nothing is known of the map.
   * The playhead is a double and off by up to 128 ns, so at the end of the session it can lie just
   * after that message: the time of the message itself is taken then.
   */
  private async timeOf(
    source: Source,
    { tNs, colorMode }: VoxelShow,
    signal: AbortSignal,
  ): Promise<bigint | "final" | null> {
    const end = source.info.validity.at(-1);
    if (tNs === null) {
      // a range of the time first seen needs a time
      return colorMode === "time" ? this.endOf(source, signal) : "final";
    }
    if (!end || tNs < end.t1_ns) return BigInt(tNs);
    if (tNs > end.t1_ns) return null;
    return end.valid ? this.endOf(source, signal) : BigInt(tNs);
  }

  /** The time of the last update of the last map. */
  private async endOf(source: Source, signal: AbortSignal): Promise<bigint> {
    if (source.end === null) {
      const lod = Math.max(0, source.info.levels.length - 1);
      const { tNs } = await live(signal, this.state(source, { t: "final", lod }, signal));
      const t1 = source.info.segments.at(-1)?.t1_ns ?? Infinity;
      // before a break the map counts as broken from its last update on
      const broken = !source.info.validity.at(-1)?.valid && Number(tNs) >= t1;
      source.end = broken ? tNs - 1n : tNs;
    }
    return source.end;
  }

  private state(
    { sessionKey, entry }: Source,
    request: VoxelStateRequest,
    signal: AbortSignal,
  ): Promise<VoxelState> {
    return fetchVoxelState(sessionKey, entry, request, signal);
  }

  /** Whether the layers are the ones the view asks for, whatever their time is. */
  private fits(want: VoxelShow, at: bigint | "final"): boolean {
    const { drawn } = this;
    if (!drawn || drawn.show.colorMode !== want.colorMode) return false;
    if ((drawn.at === "final") !== (at === "final")) return false;
    if (want.colorMode === "time") return true;
    if (drawn.show.cropEdgeM !== want.cropEdgeM) return false;
    return !drawn.crop || !needsRefetch(drawn.crop, want.center, SETTINGS.cropRefetchMargin);
  }

  /** Whether the layers show this map already, or are to be kept for now. */
  private isDrawn({ info }: Source, want: VoxelShow, at: bigint | "final"): boolean {
    const { drawn } = this;
    if (!drawn || !this.fits(want, at)) return false;
    // work that was stopped can leave the layers at different times
    if (drawn.followed && at !== "final") return drawn.followed.every((layer) => layer.at === at);
    if (drawn.at === at) return true;
    // Deltas do not tell which bucket a voxel belongs to, so in the time mode the buckets are
    // fetched again now and then.
    if (!want.playing || at === "final" || drawn.at === "final") return false;
    const [from, to] = [Number(drawn.at), Number(at)];
    return (
      from <= to &&
      performance.now() - drawn.fetchedAt < SETTINGS.timeModeRefreshMs &&
      info.segments.some((s) => s.t0_ns <= from && to < s.t1_ns)
    );
  }

  /** Brings the layers forward with deltas; false when the map has to be fetched instead. */
  private async follow(
    source: Source,
    want: VoxelShow,
    at: bigint | "final",
    signal: AbortSignal,
  ): Promise<boolean> {
    const { drawn } = this;
    // also the first request after playing stopped
    if (!want.playing && !this.settled?.playing) return false;
    if (!drawn?.followed || at === "final" || drawn.at === "final") return false;
    const reach = BigInt(SETTINGS.maxDeltaSpanS * NS_PER_S);
    const isNear = (layer: Followed) => layer.at <= at && at - layer.at <= reach;
    if (!this.fits(want, at) || !drawn.followed.every(isNear)) return false;
    const done = await Promise.all(
      drawn.followed.map((layer) => this.advance(source, layer, at, signal)),
    );
    if (done.includes(false)) return false;
    this.api.invalidate();
    return true;
  }

  /** Applies the deltas of one layer up to `to`; false at a break or when they do not fit. */
  private async advance(
    { sessionKey, entry }: Source,
    layer: Followed,
    to: bigint,
    signal: AbortSignal,
  ): Promise<boolean> {
    while (layer.at < to) {
      const range = { t0: layer.at, t1: to, lod: layer.lod };
      const { bytes, truncated } = await live(
        signal,
        fetchVoxelDeltas(sessionKey, entry, range, signal),
      );
      const records = parseDeltas(bytes);
      const last = records.at(-1)?.tNs;
      if (records.some((r) => r.blocks === null)) return false;
      if (truncated && (last === undefined || last <= layer.at)) return false;
      const { crop, mode, voxelSize } = layer;
      const parts = records.map(({ blocks }) =>
        blocks && crop ? cropBlocks(blocks, voxelSize, crop, mode) : (blocks ?? new Uint8Array()),
      );
      const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
      let length = 0;
      for (const part of parts) {
        all.set(part, length);
        length += part.byteLength;
      }
      try {
        // in order: a later block replaces an earlier one of the same place
        if (length > 0) this.api.layers.update(layer.id, all);
      } catch (e) {
        // the layer is empty now
        this.drawn = null;
        if (isTooLarge(e)) return false;
        throw e;
      }
      layer.at = truncated && last !== undefined ? last : to;
    }
    return true;
  }

  /** Fetches the map of `at` and draws it. */
  private async load(
    source: Source,
    want: VoxelShow,
    at: bigint | "final",
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.drawn) this.tell({ state: "loading" });
    try {
      const isShown =
        want.colorMode === "time" && at !== "final"
          ? await this.loadBuckets(source, want, at, signal)
          : await this.loadLevels(source, want, at, signal);
      if (isShown) {
        source.gap = null;
        this.api.invalidate();
        this.tellShown(want);
      } else {
        this.clear();
        this.tell({ state: "failed", code: "too_large" });
      }
    } catch (e) {
      if (signal.aborted) throw e;
      // a map of another time would be wrong here
      this.clear();
      throw e;
    }
  }

  /**
   * Layers 0 and 1. A crop box that is too large is halved, a coarse map that is too large gives
   * way to the next coarser level; false when no level fits.
   */
  private async loadLevels(
    source: Source,
    want: VoxelShow,
    at: bigint | "final",
    signal: AbortSignal,
  ): Promise<boolean> {
    const { levels, voxels_per_level } = source.info;
    const voxelsPerLevel = [...voxels_per_level];
    const askedM = want.cropEdgeM;
    let edgeM = this.shrunk?.askedM === askedM ? this.shrunk.edgeM : askedM;
    let shrinks = 0;
    for (;;) {
      const crop = edgeM > 0 ? this.boxOf(want.center, edgeM) : null;
      const plan = planLod({
        levels,
        voxelsPerLevel,
        crop,
        budgets: { coarse: SETTINGS.coarseBudgetVoxels, detail: SETTINGS.detailBudgetVoxels },
      });
      const problem = await this.draw(source, plan, at, signal, (followed) => {
        this.drawn = {
          show: want,
          at,
          followed,
          crop: plan.detail?.crop ?? null,
          edgeM,
          lod: plan.coarse.lod,
          isPartial: edgeM === 0 && askedM > 0,
          fetchedAt: performance.now(),
        };
      });
      if (problem === null) return true;
      if (problem === "coarse") {
        if (plan.coarse.lod >= levels.length - 1) {
          this.api.report(new Refused("layer_too_large", "no level of the map fits"));
          return false;
        }
        voxelsPerLevel.fill(Infinity, 0, plan.coarse.lod + 1);
      } else if (shrinks++ < MAX_SHRINKS) {
        edgeM /= 2;
        // the next map starts with this edge
        this.shrunk = { askedM, edgeM };
      } else {
        this.api.report(new Refused("layer_too_large", `no crop box down to ${edgeM} m fits`));
        edgeM = 0;
      }
    }
  }

  /** The box that is drawn while the robot is in its inner part, else one around the robot. */
  private boxOf(center: Vec3, edgeM: number): CropBox {
    const { drawn } = this;
    const keep =
      drawn?.crop &&
      drawn.edgeM === edgeM &&
      !needsRefetch(drawn.crop, center, SETTINGS.cropRefetchMargin);
    return keep && drawn.crop ? drawn.crop : cropAround(center, edgeM);
  }

  /** Fetches and draws a plan; names the part that is too large, null when all is drawn. */
  private async draw(
    source: Source,
    { coarse, detail }: LodPlan,
    at: bigint | "final",
    signal: AbortSignal,
    done: (followed: Followed[]) => void,
  ): Promise<"coarse" | "detail" | null> {
    const both = new AbortController();
    const stop = () => both.abort();
    signal.addEventListener("abort", stop);
    try {
      const ask = (lod: number, crop: CropBox | null, cropMode: "inside" | "outside") =>
        this.stateOrTooLarge(
          source,
          { t: at, lod, ...(crop && { crop, cropMode }) },
          both.signal,
          lod === coarse.lod && lod >= source.info.levels.length - 1,
        );
      const coarseAnswer = ask(coarse.lod, coarse.crop, "outside");
      // it is awaited second: a failure before that is no unhandled one
      coarseAnswer.catch(() => {});
      const box = detail && (await live(signal, ask(detail.lod, detail.crop, "inside")));
      if (detail && !box) return "detail";
      const all = await live(signal, coarseAnswer);
      if (!all) return "coarse";

      // From here to the end nothing is awaited: no frame shows one layer without the other.
      const { layers } = this.api;
      this.drawn = null;
      this.clearBuckets(0);
      try {
        layers.replace(COARSE, all.full, all.resolution, null);
      } catch (e) {
        if (isTooLarge(e)) return "coarse";
        throw e;
      }
      if (box) {
        try {
          layers.replace(DETAIL, box.full, box.resolution, null);
        } catch (e) {
          if (isTooLarge(e)) return "detail";
          throw e;
        }
      } else {
        layers.clear(DETAIL);
      }
      this.outline.draw(detail?.crop ?? null);
      const time = at === "final" ? 0n : at;
      done([
        {
          id: COARSE,
          lod: coarse.lod,
          voxelSize: all.resolution,
          crop: coarse.crop,
          mode: "outside",
          at: time,
        },
        ...(box && detail
          ? [
              {
                id: DETAIL,
                lod: detail.lod,
                voxelSize: box.resolution,
                crop: detail.crop,
                mode: "inside" as const,
                at: time,
              },
            ]
          : []),
      ]);
      return null;
    } finally {
      signal.removeEventListener("abort", stop);
      stop();
    }
  }

  /** A state, or null when it has more voxels than its budget or is too large to be sent. */
  private async stateOrTooLarge(
    source: Source,
    request: VoxelStateRequest,
    signal: AbortSignal,
    isLast: boolean,
  ): Promise<VoxelState | null> {
    const budget =
      request.cropMode === "inside" ? SETTINGS.detailBudgetVoxels : SETTINGS.coarseBudgetVoxels;
    try {
      const state = await this.state(source, request, signal);
      // there is no coarser level than the last one
      return state.voxels > budget && !isLast ? null : state;
    } catch (e) {
      // the requests are well formed: what the server refuses is the size of the answer
      if (e instanceof ApiError && e.code === "invalid_request") return null;
      throw e;
    }
  }

  /** Layers 2 and up; false when no level fits. */
  private async loadBuckets(
    source: Source,
    want: VoxelShow,
    at: bigint,
    signal: AbortSignal,
  ): Promise<boolean> {
    const { levels, voxels_per_level, segments } = source.info;
    const t = Number(at);
    const segment = segments.findLast((s) => s.t0_ns <= t);
    // without one the server says why there is no map
    const seconds = (to: number) => (segment ? (to - segment.t0_ns) / NS_PER_S : 0);
    const buckets = timeBuckets(seconds(segment?.t1_ns ?? 0), SETTINGS.timeBuckets);
    const tints = timeBucketTints(buckets.length);
    const begun = buckets.filter((b) => b.from <= seconds(t));
    const { layers } = this.api;

    const first = planLod({
      levels,
      voxelsPerLevel: voxels_per_level,
      crop: null,
      budgets: { coarse: SETTINGS.coarseBudgetVoxels, detail: 0 },
    }).coarse.lod;
    for (let lod = first; lod < Math.max(1, levels.length); lod++) {
      const isLast = lod >= levels.length - 1;
      const states = await mapLimited(begun, SETTINGS.timeBucketRequests, (seen) =>
        live(signal, this.stateOrTooLarge(source, { t: at, lod, seen }, signal, isLast)),
      );
      const voxels = states.reduce((n, s) => n + (s?.voxels ?? Infinity), 0);
      if (voxels > SETTINGS.coarseBudgetVoxels && !isLast) continue;
      if (states.includes(null)) break;

      // nothing is awaited from here on, as in draw()
      this.drawn = null;
      layers.clear(COARSE);
      layers.clear(DETAIL);
      this.outline.draw(null);
      this.clearBuckets(begun.length);
      try {
        states.forEach((state, i) => {
          const id = FIRST_BUCKET + i;
          if (state) layers.replace(id, state.full, state.resolution, tints[i] ?? null);
        });
      } catch (e) {
        if (!isTooLarge(e)) throw e;
        this.clear();
        continue;
      }
      this.drawn = {
        show: want,
        at,
        followed: null,
        crop: null,
        edgeM: 0,
        lod,
        isPartial: false,
        fetchedAt: performance.now(),
      };
      return true;
    }
    this.api.report(new Refused("layer_too_large", "no level of the map fits"));
    return false;
  }

  private clearBuckets(from: number): void {
    for (let i = from; i < SETTINGS.timeBuckets; i++) this.api.layers.clear(FIRST_BUCKET + i);
  }

  private clear(): void {
    this.drawn = null;
    this.api.layers.clear(COARSE);
    this.api.layers.clear(DETAIL);
    this.clearBuckets(0);
    this.outline.draw(null);
    this.api.invalidate();
  }

  /** No map can be trusted at this time: nothing is drawn. */
  private invalid(source: Source, reason: string, t0Ns: number, t1Ns: number | null): void {
    source.gap = { t0Ns, t1Ns };
    this.clear();
    this.tell({ state: "invalid", reason, t0Ns, t1Ns });
  }

  private tellShown({ tNs }: VoxelShow): void {
    if (!this.drawn) return;
    const { lod, crop, isPartial } = this.drawn;
    this.tell({ state: "shown", tNs, lod, crop, isPartial });
  }

  /** Tells the page what changed. */
  private tell(status: VoxelStatus): void {
    const text = JSON.stringify(status);
    if (text === this.told) return;
    this.told = text;
    this.api.send(status);
  }
}

/** Whether work on `before` is on the way to `next` too: the same view, going forward in time. */
function goesOn(before: VoxelShow, next: VoxelShow): boolean {
  if (before.colorMode !== next.colorMode || before.cropEdgeM !== next.cropEdgeM) return false;
  if (before.tNs === null || next.tNs === null) return before.tNs === next.tNs;
  if (before.tNs === next.tNs) return true;
  return (before.playing || next.playing) && next.tNs > before.tNs;
}

/** `map` over the items in order, at most `limit` at the same time. */
async function mapLimited<T, R>(
  items: T[],
  limit: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await map(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}
