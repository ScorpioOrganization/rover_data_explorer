// The voxel map of the 3D scene. The page says which map to draw (../voxels/messages.ts); this
// module fetches it, plans its levels of detail and keeps the geometry layers:
//   0       the coarse map of the whole area
//   1       the crop box at the recorded resolution
//   2 and up  in the colour mode "time", one per bucket of the time first seen, in place of 0 and 1
//   the last  in compare mode the final map, translucent (compareLayer.ts)
import {
  ApiError,
  fetchVoxelDeltas,
  fetchVoxelState,
  isTransient,
  type VoxelState,
  type VoxelStateRequest,
} from "../../data/api";
import type { VoxelInfo } from "../../model/generated/VoxelInfo";
import { MAX_DISTANCE } from "../camera";
import { SCENE3D_SETTINGS as SETTINGS } from "../config";
import { pickVoxel } from "../picking/rayMarch";
import { unprojectRay } from "../picking/unproject";
import type { Vec3 } from "../protocol";
import { needsRefetch } from "../voxels/cropFollow";
import { timeBucketTints, timeBuckets } from "../voxels/colorModes";
import { countVoxels, cropBlocks, parseDeltas } from "../voxels/deltas";
import { cropAround, minEdgeOf, planLod, type CropBox, type LodPlan } from "../voxels/lod";
import type {
  PickedVoxel,
  VoxelPicked,
  VoxelRequest,
  VoxelShow,
  VoxelStatus,
} from "../voxels/messages";
import { gapAt } from "../voxels/validity";
import { CompareLayer } from "./compareLayer";
import { CropOutline } from "./cropOutline";
import { isTimeOf } from "./follow";
import { Refused } from "./layers";
import type { RendererApi, SceneModule } from "./rendererApi";

const COARSE = 0;
const DETAIL = 1;
const FIRST_BUCKET = 2;
/** The asked edge of the crop box is halved this many times before the map is drawn without it. */
const MAX_SHRINKS = 3;
/**
 * Deltas only give an upper bound of the voxels of a map, so a map over its budget by that bound
 * is fetched again, which counts them, only once this part of the budget was added.
 */
const RECOUNT_PART = 0.1;
const NS_PER_S = 1e9;

interface Source {
  sessionKey: string;
  entry: string;
  info: VoxelInfo;
  /** The time of the last update of the map, once it was asked for. */
  end: bigint | null;
  /** A stretch without a map and why, from the last 409. */
  gap: { reason: string; t0Ns: number; t1Ns: number | null } | null;
}

/** A layer that deltas can bring forward. */
interface Followed {
  id: number;
  lod: number;
  voxelSize: number;
  crop: CropBox | null;
  mode: "inside" | "outside";
  /** Voxels when it was fetched, with those of all deltas since: an upper bound. */
  voxels: number;
  /** Those of the deltas alone. */
  added: number;
  budget: number;
}

/** What the layers show. All of them hold the map of one time. */
interface Drawn {
  show: VoxelShow;
  /** The time of the map. */
  at: bigint | "final";
  /** The same as the page asked for it. */
  tNs: number | null;
  /** The last update of the map, for "final" the time it is probed at. */
  lastNs: bigint;
  /** Null for the time mode, which has no crop box and takes no deltas. */
  followed: Followed[] | null;
  crop: CropBox | null;
  /** The box that is fetched again when the robot leaves its inner part, also one left out. */
  box: CropBox | null;
  edgeM: number;
  lod: number;
  /** The crop box is left out because it did not fit. */
  isPartial: boolean;
}

/** Why there is no map to draw although the time has one. */
type Problem = "too_large" | "no_level";

/** Thrown out of work whose request is out of date. */
class Aborted extends Error {}

/** The answer of `request`, unless the work was aborted meanwhile. */
async function live<T>(signal: AbortSignal, request: Promise<T>): Promise<T> {
  const answer = await request;
  if (signal.aborted) throw new Aborted();
  return answer;
}

/** The answer of a request that is sent again after a failure that may pass. */
async function retried<T>(signal: AbortSignal, send: () => Promise<T>): Promise<T> {
  for (let left = SETTINGS.requestRetries; ; left--) {
    try {
      return await send();
    } catch (e) {
      if (left <= 0 || signal.aborted || !isTransient(e)) throw e;
    }
    await new Promise((resolve) => setTimeout(resolve, SETTINGS.requestRetryMs));
    if (signal.aborted) throw new Aborted();
  }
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
  /** The last request that was begun. */
  private begun: VoxelShow | null = null;
  private drawn: Drawn | null = null;
  /** Counts the maps: every change of what the layers show makes another one. */
  private map = 0;
  private work: AbortController | null = null;
  /** How often the asked edge was halved, while the robot stays in the inner part of `box`. */
  private shrunk: { askedM: number; times: number; box: CropBox } | null = null;
  private told = "";
  private toldState: VoxelStatus["state"] | null = null;
  private readonly outline: CropOutline;
  private readonly compare: CompareLayer;

  constructor(private readonly api: RendererApi) {
    this.outline = new CropOutline(api.renderer);
    this.compare = new CompareLayer(api);
  }

  handle(request: VoxelRequest): void {
    if (request.type === "pick") {
      this.pick(request.id, request.ndc);
      return;
    }
    if (request.type === "show") {
      const before = this.want;
      this.want = request;
      // the time mode tints its layers, so either will do there
      this.api.setHeightColoring(request.colorMode !== "distance");
      this.compareWith(request);
      // what is drawn may be the map of another time until this one is here
      if (this.toldState === "shown") this.tellShown();
      // a time without a map does not wait for what is on its way
      const validity = this.source?.info.validity ?? [];
      const isGap = request.tNs !== null && gapAt(validity, request.tNs) !== null;
      if (this.work && before && (isGap || !goesOn(before, request))) this.stop();
      if (!this.work) this.start();
      return;
    }
    this.stop();
    this.compare.stop();
    this.clear();
    this.want = this.settled = this.begun = this.shrunk = null;
    this.told = "";
    this.toldState = null;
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

  /** Starts or ends compare mode: it needs a playhead, else the map is the final one itself. */
  private compareWith({ compareFinal, tNs, detail }: VoxelShow): void {
    const { source } = this;
    if (!compareFinal || tNs === null || !source) {
      this.compare.stop();
      return;
    }
    const state = (request: VoxelStateRequest, signal: AbortSignal) =>
      this.state(source, request, signal);
    this.compare.start(source.info, state, minEdgeOf(detail));
  }

  /**
   * Draws a map in a layer. The map of the playhead comes before the final one of compare mode: that
   * one gives its room up when both do not fit.
   */
  private put(id: number, { full, resolution }: VoxelState, tint: Vec3 | null): void {
    const replace = () => this.api.layers.replace(id, full, resolution, tint);
    try {
      replace();
    } catch (e) {
      if (!isTooLarge(e) || !this.compare.giveUp()) throw e;
      replace();
    }
  }

  /**
   * Answers with the first voxel behind a point of the picture, in the drawn map and of its time,
   * which may not be the asked one yet. Nothing is awaited, so the map cannot change meanwhile.
   */
  private pick(id: number, ndc: [number, number]): void {
    const send = (hit: PickedVoxel | null) =>
      this.api.send({ type: "picked", id, hit } satisfies VoxelPicked);
    const { drawn, map } = this;
    if (!drawn) return send(null);
    const { origin, dir } = unprojectRay(this.api.viewProj(), ndc);
    const hit = pickVoxel(this.api.layers.grids(), origin, dir, 2 * MAX_DISTANCE);
    if (!hit) return send(null);
    const center = hit.voxel.map((v) => (v + 0.5) * hit.resolution) as Vec3;
    const { at, lastNs, tNs: mapNs } = drawn;
    const atNs = at === "final" ? lastNs : at;
    // the box of full detail has another level than the rest
    const layer = drawn.followed?.find((f) => f.voxelSize === hit.resolution);
    const lod = layer?.lod ?? drawn.lod;
    send({ center, resolution: hit.resolution, lod, atNs, mapNs, map });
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
        const isKnown = e instanceof ApiError;
        if (!isKnown) this.api.report(e);
        const { drawn, map } = this;
        this.tell({
          state: "failed",
          code: isKnown ? e.code : "unknown",
          mapNs: drawn?.tNs ?? null,
          ...(drawn && { map }),
        });
        if (this.want !== this.begun) this.start();
        this.api.invalidate();
      },
    );
  }

  /** Works until the last request is dealt with: more can come while one is worked on. */
  private async run(source: Source, signal: AbortSignal): Promise<void> {
    while (this.want && this.want !== this.settled) {
      const { want } = this;
      this.begun = want;
      try {
        await this.show(source, want, signal);
      } catch (e) {
        if (signal.aborted || !(e instanceof ApiError) || e.code !== "voxels_invalid") throw e;
        const { reason, t0_ns, t1_ns } = e.details ?? {};
        const t = want.tNs ?? 0;
        this.invalid(source, String(reason), Number(t0_ns ?? t), Number(t1_ns ?? t));
      }
      this.settled = want;
      this.api.recovered();
    }
    this.work = null;
  }

  private async show(source: Source, want: VoxelShow, signal: AbortSignal): Promise<void> {
    const at = await this.timeOf(source, want, signal);
    if (at === null) {
      this.invalid(source, "no_data", source.info.validity.at(-1)?.t1_ns ?? 0, null);
      return;
    }
    // known without asking: the map is cleared at once
    const known = want.tNs === null ? null : gapAt(source.info.validity, want.tNs);
    if (known) {
      this.invalid(source, known.reason, known.t0Ns, known.t1Ns);
      return;
    }
    const { gap } = source;
    if (gap && want.tNs !== null && want.tNs >= gap.t0Ns && want.tNs < (gap.t1Ns ?? Infinity)) {
      // told again: another map may have been on its way meanwhile
      this.invalid(source, gap.reason, gap.t0Ns, gap.t1Ns);
      return;
    }
    if (this.drawn && this.fits(want, at)) {
      if (this.drawn.at === at || (await this.follow(source, want, at, signal))) {
        this.drawn.tNs = want.tNs;
        this.tellShown();
        return;
      }
      if (this.isKept(source, want, at)) {
        this.tellShown();
        return;
      }
    }
    await this.load(source, want, at, signal);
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
      source.end = lastTrusted(source.info, tNs);
    }
    return source.end;
  }

  private state(
    { sessionKey, entry }: Source,
    request: VoxelStateRequest,
    signal: AbortSignal,
  ): Promise<VoxelState> {
    return retried(signal, () => fetchVoxelState(sessionKey, entry, request, signal));
  }

  /** Whether the layers are the ones the view asks for, whatever their time is. */
  private fits(want: VoxelShow, at: bigint | "final"): boolean {
    const { drawn } = this;
    if (!drawn || drawn.show.colorMode !== want.colorMode) return false;
    if ((drawn.at === "final") !== (at === "final")) return false;
    if (drawn.show.detail !== want.detail) return false;
    if (want.colorMode === "time") return true;
    if (drawn.show.cropEdgeM !== want.cropEdgeM) return false;
    return !drawn.box || !hasLeft(drawn.box, want.center);
  }

  /**
   * Whether the buckets of an older time stay for now. Deltas do not tell which bucket a voxel
   * belongs to, and fetching them all takes the server too long to do it while playing.
   */
  private isKept({ info }: Source, want: VoxelShow, at: bigint | "final"): boolean {
    const { drawn } = this;
    if (!drawn || want.colorMode !== "time" || !want.playing) return false;
    if (at === "final" || drawn.at === "final") return false;
    const [from, to] = [Number(drawn.at), Number(at)];
    return from <= to && info.segments.some((s) => s.t0_ns <= from && to < s.t1_ns);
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
    const from = drawn.at;
    if (from > at || at - from > BigInt(SETTINGS.maxDeltaSpanS * NS_PER_S)) return false;
    const changes = await Promise.all(
      drawn.followed.map(async (layer) => {
        const blocks = await this.deltasOf(source, layer, from, at, signal);
        return blocks && { layer, blocks, count: countVoxels(blocks) };
      }),
    );

    // Nothing is awaited from here on: no frame shows layers of two times, and work that was
    // stopped or failed has changed none of them.
    const fits = changes.every((change) => {
      if (!change) return false;
      const { voxels, added, budget } = change.layer;
      const more = added + change.count;
      return voxels + change.count <= budget || more < budget * RECOUNT_PART;
    });
    if (!fits) return false;
    try {
      for (const change of changes) {
        if (!change || change.blocks.byteLength === 0) continue;
        this.api.layers.update(change.layer.id, change.blocks);
        change.layer.voxels += change.count;
        change.layer.added += change.count;
      }
    } catch (e) {
      // that layer is empty now
      this.clear();
      if (isTooLarge(e)) {
        // the map is fetched whole again, without the final one beside it
        this.compare.giveUp();
        return false;
      }
      throw e;
    }
    drawn.at = at;
    this.map++;
    this.api.invalidate();
    return true;
  }

  /** The blocks that changed in one layer with `from < t <= to`, in order; null at a break. */
  private async deltasOf(
    { sessionKey, entry }: Source,
    { lod, crop, mode, voxelSize }: Followed,
    from: bigint,
    to: bigint,
    signal: AbortSignal,
  ): Promise<Uint8Array | null> {
    const parts: Uint8Array[] = [];
    for (let t0 = from; t0 < to;) {
      const { bytes, truncated } = await live(
        signal,
        retried(signal, () => fetchVoxelDeltas(sessionKey, entry, { t0, t1: to, lod }, signal)),
      );
      const records = parseDeltas(bytes);
      for (const { blocks } of records) {
        if (!blocks) return null;
        parts.push(crop ? cropBlocks(blocks, voxelSize, crop, mode) : blocks);
      }
      if (!truncated) break;
      const last = records.at(-1)?.tNs;
      if (last === undefined || last <= t0) return null;
      t0 = last;
    }
    // a later block replaces an earlier one of the same place
    const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
    let length = 0;
    for (const part of parts) {
      all.set(part, length);
      length += part.byteLength;
    }
    return all;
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
      const problem =
        want.colorMode === "time" && at !== "final"
          ? await this.loadBuckets(source, want, at, signal)
          : await this.loadLevels(source, want, at, signal);
      if (problem === null) {
        source.gap = null;
        this.api.invalidate();
        this.tellShown();
      } else {
        this.clear();
        this.tell({ state: "failed", code: problem, mapNs: null });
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
   * way to the next coarser level.
   */
  private async loadLevels(
    source: Source,
    want: VoxelShow,
    at: bigint | "final",
    signal: AbortSignal,
  ): Promise<Problem | null> {
    const { levels, voxels_per_level } = source.info;
    const voxelsPerLevel = [...voxels_per_level];
    // the downsampled map has no box
    const askedM = want.detail === "downsampled" ? 0 : want.cropEdgeM;
    const { shrunk } = this;
    // a box at another place may fit with the asked edge
    if (shrunk && (shrunk.askedM !== askedM || hasLeft(shrunk.box, want.center))) {
      this.shrunk = null;
    }
    for (;;) {
      const times = this.shrunk?.times ?? 0;
      const edgeM = times > MAX_SHRINKS ? 0 : askedM / 2 ** times;
      const crop = edgeM > 0 ? this.boxOf(want.center, edgeM) : null;
      const plan = planLod({
        levels,
        voxelsPerLevel,
        crop,
        budgets: { coarse: SETTINGS.coarseBudgetVoxels, detail: SETTINGS.detailBudgetVoxels },
        minEdge: minEdgeOf(want.detail),
      });
      const problem = await this.draw(source, plan, at, signal, (followed, tNs) => {
        this.drawn = {
          show: want,
          at,
          tNs: want.tNs,
          lastNs: lastTrusted(source.info, tNs),
          followed,
          crop: plan.detail?.crop ?? null,
          box: plan.detail?.crop ?? this.shrunk?.box ?? null,
          edgeM,
          lod: plan.coarse.lod,
          isPartial: edgeM === 0 && askedM > 0,
        };
      });
      if (problem === null) return null;
      if (problem !== "detail") {
        if (plan.coarse.lod >= levels.length - 1) {
          return this.noLevel(source, at, problem === "refused");
        }
        voxelsPerLevel.fill(Infinity, 0, plan.coarse.lod + 1);
        continue;
      }
      const isLeftOut = times >= MAX_SHRINKS;
      if (isLeftOut) {
        this.api.report(new Refused("layer_too_large", `no crop box down to ${edgeM} m fits`));
      }
      // without a box the place for it is as large as the asked one: it is tried again beyond that
      const box = cropAround(want.center, isLeftOut ? askedM : edgeM / 2);
      this.shrunk = { askedM, times: times + 1, box };
    }
  }

  /** The coarsest level cannot be drawn. `isRefused`: the server did not give it. */
  private noLevel({ info }: Source, at: bigint | "final", isRefused: boolean): Problem {
    const { segments } = info;
    const last = segments.at(-1);
    const own = at === "final" ? last : segments.findLast((s) => s.t0_ns <= Number(at));
    // the levels are those of the last segment; one of another resolution can have fewer
    if (isRefused && own?.resolution !== last?.resolution) return "no_level";
    this.api.report(new Refused("layer_too_large", "no level of the map fits"));
    return "too_large";
  }

  /** The box that is drawn while the robot is in its inner part, else one around the robot. */
  private boxOf(center: Vec3, edgeM: number): CropBox {
    const { drawn } = this;
    const keep = drawn?.crop && drawn.edgeM === edgeM && !hasLeft(drawn.crop, center);
    return keep && drawn.crop ? drawn.crop : cropAround(center, edgeM);
  }

  /**
   * Fetches and draws a plan; names the part that is too large, null when all is drawn. "refused":
   * the server did not give the coarse map.
   */
  private async draw(
    source: Source,
    { coarse, detail }: LodPlan,
    at: bigint | "final",
    signal: AbortSignal,
    done: (followed: Followed[], lastNs: bigint) => void,
  ): Promise<"coarse" | "refused" | "detail" | null> {
    const both = new AbortController();
    const stop = () => both.abort();
    signal.addEventListener("abort", stop);
    const isLast = coarse.lod >= source.info.levels.length - 1;
    try {
      const ask = (lod: number, crop: CropBox | null, cropMode: "inside" | "outside") =>
        this.stateOrTooLarge(
          source,
          { t: at, lod, ...(crop && { crop, cropMode }) },
          both.signal,
          lod === coarse.lod && isLast,
        );
      const coarseAnswer = ask(coarse.lod, coarse.crop, "outside");
      // it is awaited second: a failure before that is no unhandled one
      coarseAnswer.catch(() => {});
      const box = detail && (await live(signal, ask(detail.lod, detail.crop, "inside")));
      if (detail && !box) return "detail";
      const all = await live(signal, coarseAnswer);
      if (!all) return isLast ? "refused" : "coarse";

      // From here to the end nothing is awaited: no frame shows one layer without the other.
      const { layers } = this.api;
      this.dropDrawn();
      this.clearBuckets(0);
      try {
        this.put(COARSE, all, null);
      } catch (e) {
        this.clearToRetry();
        if (isTooLarge(e)) return "coarse";
        throw e;
      }
      if (box) {
        try {
          this.put(DETAIL, box, null);
        } catch (e) {
          // the coarse map alone has a hole where the box was to be
          this.clearToRetry();
          if (isTooLarge(e)) return "detail";
          throw e;
        }
      } else {
        layers.clear(DETAIL);
      }
      this.outline.draw(detail?.crop ?? null);
      const followed: Followed[] = [
        {
          id: COARSE,
          lod: coarse.lod,
          voxelSize: all.resolution,
          crop: coarse.crop,
          mode: "outside",
          voxels: all.voxels,
          added: 0,
          // there is no coarser level than the last one
          budget: isLast ? Infinity : SETTINGS.coarseBudgetVoxels,
        },
        ...(box && detail
          ? [
              {
                id: DETAIL,
                lod: detail.lod,
                voxelSize: box.resolution,
                crop: detail.crop,
                mode: "inside" as const,
                voxels: box.voxels,
                added: 0,
                budget: SETTINGS.detailBudgetVoxels,
              },
            ]
          : []),
      ];
      done(followed, all.tNs);
      this.compare.show(true);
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
      // the requests are well formed: the answer is too large, or a segment of another resolution
      // does not have the level (noLevel)
      if (e instanceof ApiError && e.code === "invalid_request") return null;
      throw e;
    }
  }

  /** Layers 2 and up. */
  private async loadBuckets(
    source: Source,
    want: VoxelShow,
    at: bigint,
    signal: AbortSignal,
  ): Promise<Problem | null> {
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
      minEdge: minEdgeOf(want.detail),
    }).coarse.lod;
    for (let lod = first; lod < Math.max(1, levels.length); lod++) {
      const isLast = lod >= levels.length - 1;
      const states = await mapLimited(begun, SETTINGS.timeBucketRequests, (seen) =>
        live(signal, this.stateOrTooLarge(source, { t: at, lod, seen }, signal, isLast)),
      );
      const voxels = states.reduce((n, s) => n + (s?.voxels ?? Infinity), 0);
      if (voxels > SETTINGS.coarseBudgetVoxels && !isLast) continue;
      if (states.includes(null)) return this.noLevel(source, at, true);

      // nothing is awaited from here on, as in draw()
      this.dropDrawn();
      layers.clear(COARSE);
      layers.clear(DETAIL);
      this.outline.draw(null);
      this.clearBuckets(begun.length);
      try {
        states.forEach((state, i) => {
          const id = FIRST_BUCKET + i;
          if (state) this.put(id, state, tints[i] ?? null);
        });
      } catch (e) {
        if (!isTooLarge(e)) throw e;
        this.clearToRetry();
        continue;
      }
      this.drawn = {
        show: want,
        at,
        tNs: want.tNs,
        lastNs: at,
        followed: null,
        crop: null,
        box: null,
        edgeM: 0,
        lod,
        isPartial: false,
      };
      this.compare.show(true);
      return null;
    }
    return this.noLevel(source, at, false);
  }

  private clearBuckets(from: number): void {
    for (let i = from; i < SETTINGS.timeBuckets; i++) this.api.layers.clear(FIRST_BUCKET + i);
  }

  private dropDrawn(): void {
    this.drawn = null;
    this.map++;
  }

  private clear(): void {
    this.dropDrawn();
    this.api.layers.clear(COARSE);
    this.api.layers.clear(DETAIL);
    this.clearBuckets(0);
    this.outline.draw(null);
    this.compare.show(false);
    this.api.invalidate();
  }

  /** Clears what did not fit: the view is empty until a smaller map is here. */
  private clearToRetry(): void {
    this.clear();
    this.tell({ state: "loading" });
  }

  /** No map can be trusted at this time: nothing is drawn. */
  private invalid(source: Source, reason: string, t0Ns: number, t1Ns: number | null): void {
    source.gap = { reason, t0Ns, t1Ns };
    this.clear();
    this.tell({ state: "invalid", reason, t0Ns, t1Ns });
  }

  /** Tells the page which map is drawn, and whether it is the last one it asked for. */
  private tellShown(): void {
    if (!this.drawn || !this.want) return;
    const { tNs, lod, crop, isPartial } = this.drawn;
    const isCurrent = isTimeOf(tNs, this.want);
    this.tell({ state: "shown", map: this.map, tNs, lod, crop, isPartial, isCurrent });
  }

  /** Tells the page what changed. */
  private tell(status: VoxelStatus): void {
    const text = JSON.stringify(status);
    if (text === this.told) return;
    this.told = text;
    this.toldState = status.state;
    this.api.send(status);
  }
}

/** The last time a map with this last update can be trusted: before a break, just before it. */
function lastTrusted({ segments, validity }: VoxelInfo, tNs: bigint): bigint {
  // before a break the map counts as broken from its last update on
  const t1 = segments.at(-1)?.t1_ns ?? Infinity;
  return !validity.at(-1)?.valid && Number(tNs) >= t1 ? tNs - 1n : tNs;
}

/** Whether the robot left the inner part of the box. */
const hasLeft = (box: CropBox, robot: Vec3) => needsRefetch(box, robot, SETTINGS.cropRefetchMargin);

/** Whether work on `before` is on the way to `next` too: the same view, going forward in time. */
function goesOn(before: VoxelShow, next: VoxelShow): boolean {
  if (before.colorMode !== next.colorMode || before.cropEdgeM !== next.cropEdgeM) return false;
  if (before.detail !== next.detail) return false;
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
