import { beforeEach, describe, expect, it, vi } from "vitest";
import type { VoxelInfo } from "../../model/generated/VoxelInfo";
import { fakeR3v } from "../../test/fakeR3v";
import { apiErrorResponse, brokenBody, mockFetch, type FetchCall } from "../../test/fetchMock";
import { blocksOf, deltaBytes, fullBytes, type Block } from "../../test/voxelBytes";
import { SCENE3D_SETTINGS } from "../config";
import type {
  VoxelCompare,
  VoxelPicked,
  VoxelRequest,
  VoxelShow,
  VoxelStatus,
} from "../voxels/messages";
import { VoxelLayers } from "./layers";
import { voxelModule } from "./voxelModule";

// a failed request is asked for again without a wait; the times below are made for 32 buckets
vi.mock("../config", async (original) => {
  const { SCENE3D_SETTINGS: real } = await original<typeof import("../config")>();
  return { SCENE3D_SETTINGS: { ...real, requestRetryMs: 0, timeBuckets: 32 } };
});

const S = 1_000_000_000;
const LEVELS = [0.02, 0.08, 0.32];
/** A map that fits at full detail, and one that needs a coarse level and a crop box. */
const SMALL = [1000, 100, 10];
const BIG = [9e6, 7e5, 5e4];

const info = (counts = SMALL, more: Partial<VoxelInfo> = {}): VoxelInfo => ({
  levels: LEVELS,
  voxels_per_level: counts,
  extent: { min: [-1, 0, -1], max: [1, 1, 1] },
  segments: [{ t0_ns: S, t1_ns: 100 * S + 1, session: 7, resolution: 0.02 }],
  validity: [{ t0_ns: S, t1_ns: 100 * S + 1, valid: true, reason: null }],
  ...more,
});

/** The answer of /state; the voxel edge is that of the level unless told otherwise. */
function stateResponse(c: FetchCall, more: { voxels?: number; resolution?: number } = {}) {
  const lod = Number(c.query.get("lod"));
  const t = c.query.get("t");
  return new Response(new Uint8Array(32_784), {
    headers: {
      "x-rde-t-ns": t === "final" || t === null ? String(100 * S) : t,
      "x-rde-session": "7",
      "x-rde-sequence": "1",
      "x-rde-resolution": String(more.resolution ?? LEVELS[lod]),
      "x-rde-lod": String(lod),
      "x-rde-voxels": String(more.voxels ?? 100),
    },
  });
}

const invalid = (reason: string, t0_ns: number, t1_ns: number) =>
  Response.json(
    { error: { code: "voxels_invalid", message: "m", details: { t0_ns, t1_ns, reason } } },
    { status: 409 },
  );

/**
 * A view projection that keeps x and y and looks along -Z: ndc (x, y, 0) is (x, y, 5) and depth
 * 0.5 is z = -5, so the voxels with x and y from -1 to 1 can be picked.
 */
const DOWN_Z = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, -1 / 20, 0],
  [0, 0, 1 / 4, 1],
];

type Answer = (c: FetchCall) => Response | Promise<Response>;

function setup(routes: { state?: Answer; deltas?: Answer } = {}, of = info()) {
  const fake = fakeR3v();
  const statuses: VoxelStatus[] = [];
  const picks: VoxelPicked[] = [];
  const compares: (string | null)[] = [];
  const report = vi.fn();
  const recovered = vi.fn();
  const invalidate = vi.fn();
  const layers = new VoxelLayers(fake.r3v, fake.renderer);
  const { calls } = mockFetch({
    "GET /api/v1/sessions/k/voxels/v/state": routes.state ?? ((c) => stateResponse(c)),
    "GET /api/v1/sessions/k/voxels/v/deltas":
      routes.deltas ?? (() => new Response(new Uint8Array())),
  });
  const setHeightColoring = vi.fn();
  const module = voxelModule({
    setHeightColoring,
    setLevelHeight: vi.fn(),
    r3v: fake.r3v,
    renderer: fake.renderer,
    layers,
    invalidate,
    send: (s) => {
      const sent = s as VoxelStatus | VoxelPicked | VoxelCompare;
      if ("state" in sent) statuses.push(sent);
      else if (sent.type === "compare") compares.push(sent.problem);
      else picks.push(sent);
    },
    report,
    recovered,
    viewProj: () => DOWN_Z,
  });
  const send = (r: VoxelRequest) => module.handle(r);
  send({ type: "source", sessionKey: "k", entry: "v", info: of });
  const show = (tNs: number | null, more: Partial<VoxelShow> = {}) =>
    send({
      type: "show",
      tNs,
      playing: false,
      colorMode: "height",
      center: [0, 0, 0],
      cropEdgeM: 12,
      detail: "full",
      compareFinal: false,
      ...more,
    });
  const shown = (tNs: number | null) =>
    vi.waitFor(() => expect(statuses.at(-1)).toMatchObject({ state: "shown", tNs }));
  const of_ = (kind: "state" | "deltas") => calls.filter((c) => c.path.endsWith(`/${kind}`));
  /** The layer numbers of the uploads. */
  const uploads = () => fake.renderer.update_geometry_layer.mock.calls.map((c) => c[0] as number);
  return {
    setHeightColoring,
    ...fake,
    statuses,
    picks,
    compares,
    layers,
    report,
    recovered,
    invalidate,
    calls,
    states: () => of_("state"),
    deltas: () => of_("deltas"),
    send,
    show,
    shown,
    uploads,
  };
}

/** The crop parameter as numbers. */
const cropOf = (c: FetchCall | undefined) => c?.query.get("crop")?.split(",").map(Number);
const edgeOf = (c: FetchCall | undefined) => {
  const crop = cropOf(c);
  return crop ? (crop[3] ?? 0) - (crop[0] ?? 0) : null;
};

/** Lets the answers that are ready arrive. */
const pause = () => new Promise((r) => setTimeout(r, 10));

beforeEach(() => void vi.restoreAllMocks());

describe("voxel module", () => {
  it("replaces the layer with fetched state and sets its voxel size from the resolution header", async () => {
    const w = setup({ state: (c) => stateResponse(c, { resolution: 0.05 }) });
    w.show(5 * S);
    await w.shown(5 * S);
    expect(w.states().map((c) => c.url)).toEqual([
      `/api/v1/sessions/k/voxels/v/state?t=${5 * S}&lod=0`,
    ]);
    expect(w.tesselators).toHaveLength(1);
    expect(w.tesselators[0]?.configure).toHaveBeenCalledWith({ voxel_size: 0.05 });
    expect(w.tesselators[0]?.replace_input_bytes).toHaveBeenCalledOnce();
    // coloured by height
    expect(w.renderer.set_geometry_layer_color).toHaveBeenCalledWith(0, null);
    expect(w.invalidate).toHaveBeenCalled();
  });

  it("says that it loads until there is a map", async () => {
    const w = setup();
    w.show(5 * S);
    await vi.waitFor(() => expect(w.statuses[0]).toEqual({ state: "loading" }));
    await w.shown(5 * S);
    w.show(6 * S);
    await w.shown(6 * S);
    expect(w.statuses.filter((s) => s.state === "loading")).toHaveLength(1);
  });

  it("applies deltas while playing without replacing the layer", async () => {
    const blocks: Block[] = [[0, 0, 0, 7]];
    const w = setup({
      deltas: () => new Response(deltaBytes([6_000_000_001n, blocks], [7_000_000_000n, []])),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(7 * S, { playing: true });
    await w.shown(7 * S);
    expect(w.deltas().map((c) => c.url)).toEqual([
      `/api/v1/sessions/k/voxels/v/deltas?t0=${5 * S}&t1=${7 * S}&lod=0`,
    ]);
    const [tesselator] = w.tesselators;
    expect(tesselator?.update_input_bytes).toHaveBeenCalledOnce();
    expect(blocksOf(tesselator?.update_input_bytes.mock.calls[0]?.[0] as Uint8Array)).toEqual(
      blocks,
    );
    expect(tesselator?.replace_input_bytes).toHaveBeenCalledOnce();
    expect(w.states()).toHaveLength(1);
    // the next step starts where this one ended
    w.show(8 * S, { playing: true });
    await w.shown(8 * S);
    expect(w.deltas()[1]?.query.get("t0")).toBe(String(7 * S));
  });

  it("follows with deltas once more when playing stops, and fetches state for a jump", async () => {
    const w = setup();
    w.show(5 * S, { playing: true });
    await w.shown(5 * S);
    w.show(6 * S);
    await w.shown(6 * S);
    expect([w.states().length, w.deltas().length]).toEqual([1, 1]);
    w.show(7 * S);
    await w.shown(7 * S);
    expect([w.states().length, w.deltas().length]).toEqual([2, 1]);
    // back in time while playing
    w.show(3 * S, { playing: true });
    await w.shown(3 * S);
    expect([w.states().length, w.deltas().length]).toEqual([3, 1]);
  });

  it("fetches state instead of the deltas of a long stretch", async () => {
    const end = 1000 * S;
    const long = info(SMALL, {
      segments: [{ t0_ns: S, t1_ns: end, session: 7, resolution: 0.02 }],
      validity: [{ t0_ns: S, t1_ns: end, valid: true, reason: null }],
    });
    const w = setup({}, long);
    w.show(5 * S, { playing: true });
    await w.shown(5 * S);
    const far = (6 + SCENE3D_SETTINGS.maxDeltaSpanS) * S;
    w.show(far, { playing: true });
    await w.shown(far);
    expect([w.states().length, w.deltas().length]).toEqual([2, 0]);
  });

  it("asks for the rest of a truncated answer from its last record on", async () => {
    const w = setup({
      deltas: (c) =>
        c.query.get("t0") === String(5 * S)
          ? new Response(deltaBytes([6_000_000_001n, [[0, 0, 0, 1]]]), {
              headers: { "x-rde-truncated": "true" },
            })
          : new Response(deltaBytes([7_000_000_000n, [[4, 0, 0, 1]]])),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(9 * S, { playing: true });
    await w.shown(9 * S);
    expect(w.deltas().map((c) => [c.query.get("t0"), c.query.get("t1")])).toEqual([
      [String(5 * S), String(9 * S)],
      ["6000000001", String(9 * S)],
    ]);
    // both parts at once
    const applied = w.tesselators[0]?.update_input_bytes.mock.calls ?? [];
    expect(applied.map(([bytes]) => blocksOf(bytes as Uint8Array))).toEqual([
      [
        [0, 0, 0, 1],
        [4, 0, 0, 1],
      ],
    ]);
  });

  it("refetches state when a break record arrives", async () => {
    const w = setup({
      deltas: () =>
        new Response(deltaBytes([6_000_000_000n, [[0, 0, 0, 1]]], [6_500_000_000n, null])),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(7 * S, { playing: true });
    await w.shown(7 * S);
    expect(w.states().map((c) => c.query.get("t"))).toEqual([String(5 * S), String(7 * S)]);
    expect(w.tesselators[0]?.update_input_bytes).not.toHaveBeenCalled();
  });

  it("clears the layers and shows nothing on 409 voxels_invalid", async () => {
    const w = setup({
      state: (c) =>
        c.query.get("t") === String(20 * S)
          ? invalid("sequence_gap", 18 * S, 30 * S)
          : stateResponse(c),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(20 * S);
    await vi.waitFor(() =>
      expect(w.statuses.at(-1)).toEqual({
        state: "invalid",
        reason: "sequence_gap",
        t0Ns: 18 * S,
        t1Ns: 30 * S,
      }),
    );
    expect(w.renderer.clear_geometry_layer).toHaveBeenLastCalledWith(0);
    expect(w.report).not.toHaveBeenCalled();
    // the rest of the stretch is known; after it the map is asked for again
    w.show(25 * S, { playing: true });
    w.show(29 * S, { playing: true });
    w.show(30 * S, { playing: true });
    await w.shown(30 * S);
    expect(w.states().map((c) => c.query.get("t"))).toEqual([5, 20, 30].map((s) => String(s * S)));
  });

  it("clears the map after the last voxel message, also while playing, without a request", async () => {
    const w = setup();
    w.show(99 * S);
    await w.shown(99 * S);
    w.show(101 * S, { playing: true });
    await vi.waitFor(() =>
      expect(w.statuses.at(-1)).toEqual({
        state: "invalid",
        reason: "no_data",
        t0Ns: 100 * S + 1,
        t1Ns: null,
      }),
    );
    expect(w.renderer.clear_geometry_layer).toHaveBeenLastCalledWith(0);
    const told = w.statuses.length;
    w.show(102 * S, { playing: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(w.statuses).toHaveLength(told);
    expect(w.calls).toHaveLength(1);
  });

  it("shows the last map at the end of the session, whose time is rounded as a number", async () => {
    // the last message, and the playhead at the session end: the double after it
    const last = 1_764_410_499_123_456_700n;
    const end = Number(last);
    expect(BigInt(end)).toBeGreaterThan(last);
    const w = setup(
      {
        state: (c) => {
          const t = c.query.get("t") ?? "";
          if (t !== "final" && BigInt(t) > last) return invalid("no_data", end, end);
          const response = stateResponse(c);
          if (t === "final") response.headers.set("x-rde-t-ns", String(last));
          return response;
        },
      },
      info(SMALL, {
        segments: [{ t0_ns: end - 50 * S, t1_ns: end, session: 7, resolution: 0.02 }],
        validity: [{ t0_ns: end - 50 * S, t1_ns: end, valid: true, reason: null }],
      }),
    );
    w.show(end);
    await w.shown(end);
    expect(w.states().at(-1)?.query.get("t")).toBe(String(last));
  });

  it("shrinks the crop when the budget is exceeded", async () => {
    const budget = SCENE3D_SETTINGS.detailBudgetVoxels;
    const w = setup(
      {
        state: (c) =>
          stateResponse(c, {
            voxels: c.query.get("lod") === "0" && (edgeOf(c) ?? 0) > 3 ? budget + 1 : 100,
          }),
      },
      info(BIG),
    );
    w.show(5 * S);
    await w.shown(5 * S);
    const inside = w.states().filter((c) => c.query.get("crop_mode") === "inside");
    expect(inside.map(edgeOf)).toEqual([12, 6, 3]);
    // the coarse layer leaves out the box that is drawn
    const outside = w.states().filter((c) => c.query.get("crop_mode") === "outside");
    expect(edgeOf(outside.at(-1))).toBe(3);
    expect(w.statuses.at(-1)).toMatchObject({
      crop: { min: [-1.5, -1.5, -1.5] },
      isPartial: false,
    });
    expect(w.report).not.toHaveBeenCalled();
  });

  it("clears the layer and refetches smaller when update_geometry_layer throws RangeError", async () => {
    const w = setup({}, info(BIG));
    let failures = 1;
    w.renderer.update_geometry_layer.mockImplementation((layer: number) => {
      if (layer === 1 && failures-- > 0) throw new RangeError("too large");
    });
    w.show(5 * S);
    await w.shown(5 * S);
    expect(w.renderer.clear_geometry_layer).toHaveBeenCalledWith(1);
    const inside = w.states().filter((c) => c.query.get("crop_mode") === "inside");
    expect(inside.map(edgeOf)).toEqual([12, 6]);
    expect(w.report).not.toHaveBeenCalled();
  });

  it("takes the next coarser level when the coarse layer does not fit", async () => {
    const w = setup({}, info(BIG));
    let failures = 1;
    w.renderer.update_geometry_layer.mockImplementation((layer: number) => {
      if (layer === 0 && failures-- > 0) throw new RangeError("too large");
    });
    w.show(5 * S);
    await w.shown(5 * S);
    const outside = w.states().filter((c) => c.query.get("crop_mode") === "outside");
    expect(outside.map((c) => c.query.get("lod"))).toEqual(["1", "2"]);
  });

  it("draws the map without the box and reports an error when no box fits", async () => {
    const w = setup({}, info(BIG));
    w.renderer.update_geometry_layer.mockImplementation((layer: number) => {
      if (layer === 1) throw new RangeError("too large");
    });
    w.show(5 * S);
    await w.shown(5 * S);
    const inside = w.states().filter((c) => c.query.get("crop_mode") === "inside");
    expect(inside.map(edgeOf)).toEqual([12, 6, 3, 1.5]);
    expect(w.states().at(-1)?.query.has("crop")).toBe(false);
    expect(w.statuses.at(-1)).toMatchObject({ crop: null, isPartial: true });
    expect(w.report).toHaveBeenCalledOnce();
    expect(w.report.mock.calls[0]?.[0]).toMatchObject({ code: "layer_too_large" });
  });

  it("reports an error and draws nothing when no level fits", async () => {
    const w = setup();
    w.renderer.update_geometry_layer.mockImplementation(() => {
      throw new RangeError("too large");
    });
    w.show(5 * S);
    await vi.waitFor(() =>
      expect(w.statuses.at(-1)).toEqual({ state: "failed", code: "too_large", mapNs: null }),
    );
    expect(w.report.mock.calls[0]?.[0]).toMatchObject({ code: "layer_too_large" });
    expect(
      w.states().filter((c) => !c.query.has("crop") || c.query.get("crop_mode") === "outside"),
    ).toHaveLength(3);
  });

  it("takes a coarser level for a map the server cannot send", async () => {
    const w = setup({
      state: (c) =>
        c.query.get("lod") === "0" && !c.query.has("crop")
          ? apiErrorResponse(400, "invalid_request")
          : stateResponse(c),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    expect(w.statuses.at(-1)).toMatchObject({ lod: 1 });
  });

  it("cancels a stale state request when the playhead moves again", async () => {
    let answer: (r: Response) => void = () => {};
    const w = setup({
      state: (c) =>
        c.query.get("t") === String(5 * S)
          ? new Promise<Response>((resolve) => (answer = resolve))
          : stateResponse(c),
    });
    w.show(5 * S);
    await vi.waitFor(() => expect(w.states()).toHaveLength(1));
    w.show(6 * S);
    expect(w.states()[0]?.signal?.aborted).toBe(true);
    await w.shown(6 * S);
    // an answer that comes all the same is not drawn
    answer(stateResponse(w.states()[0] as FetchCall));
    await new Promise((r) => setTimeout(r, 10));
    expect(w.tesselators[0]?.replace_input_bytes).toHaveBeenCalledOnce();
    expect(w.statuses.at(-1)).toMatchObject({ tNs: 6 * S });
  });

  it("does not cancel the request while playing: the next step waits for it", async () => {
    let answer: () => void = () => {};
    const w = setup({
      state: (c) => new Promise<Response>((resolve) => (answer = () => resolve(stateResponse(c)))),
    });
    w.show(5 * S, { playing: true });
    await vi.waitFor(() => expect(w.states()).toHaveLength(1));
    w.show(6 * S, { playing: true });
    w.show(7 * S, { playing: true });
    expect(w.states()[0]?.signal?.aborted).toBe(false);
    answer();
    await w.shown(7 * S);
    expect(w.states()).toHaveLength(1);
    expect(w.deltas().map((c) => c.query.get("t1"))).toEqual([String(7 * S)]);
  });

  it("reconfigures the tesselator voxel size when x-rde-resolution changes between fetches", async () => {
    // scene_reconfigures_on_resolution_change
    const w = setup({
      state: (c) =>
        stateResponse(c, { resolution: c.query.get("t") === String(5 * S) ? 0.02 : 0.04 }),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(50 * S);
    await w.shown(50 * S);
    expect(w.tesselators.map((t) => t.configure.mock.calls)).toEqual([
      [[{ voxel_size: 0.02 }]],
      [[{ voxel_size: 0.04 }]],
    ]);
    expect(w.renderer.clear_geometry_layer).toHaveBeenCalledWith(0);
  });

  it("draws the crop box outline with 12 edges and removes it with the detail layer", async () => {
    const w = setup({}, info(BIG));
    w.show(5 * S);
    await w.shown(5 * S);
    const lines = w.renderer.create_line_strip.mock.calls as unknown as [{ points: number[][] }][];
    expect(lines).toHaveLength(12);
    const edges = lines.map(([{ points }]) => points.map(String).sort().join(" "));
    expect(new Set(edges).size).toBe(12);
    for (const [{ points }] of lines) {
      const [a, b] = points as [number[], number[]];
      // an edge runs along one axis, from one side of the box to the other
      expect(a.filter((v, axis) => v !== b[axis])).toHaveLength(1);
      expect([...a, ...b].every((v) => Math.abs(v) === 6)).toBe(true);
    }
    // the same lines move with the box
    w.show(6 * S, { center: [20, 0, 0] });
    await w.shown(6 * S);
    expect(w.renderer.create_line_strip).toHaveBeenCalledTimes(12);
    expect(w.renderer.update_line_strip).toHaveBeenCalledTimes(12);
    w.show(6 * S, { cropEdgeM: 0 });
    await vi.waitFor(() => expect(w.renderer.remove_line_strip).toHaveBeenCalledTimes(12));
    expect(w.renderer.clear_geometry_layer).toHaveBeenCalledWith(1);
  });

  it("crops the deltas of the coarse and the detail layer", async () => {
    // a block in the box and one far outside, in voxels of the level
    const near: Block = [0, 0, 0, 0xffffffff];
    const far: Block = [4000, 0, 0, 0xffffffff];
    const w = setup(
      { deltas: () => new Response(deltaBytes([6_000_000_000n, [near, far]])) },
      info(BIG),
    );
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(7 * S, { playing: true });
    await w.shown(7 * S);
    expect(
      w
        .deltas()
        .map((c) => c.query.get("lod"))
        .sort(),
    ).toEqual(["0", "1"]);
    const applied = (i: number) =>
      blocksOf(w.tesselators[i]?.update_input_bytes.mock.calls[0]?.[0] as Uint8Array);
    const bySize = (size: number) =>
      w.tesselators.findIndex((t) => t.configure.mock.calls[0]?.[0].voxel_size === size);
    expect(applied(bySize(0.08))).toEqual([far]);
    expect(applied(bySize(0.02))).toEqual([near]);
  });

  it("moves the box when the robot leaves its inner part, not before", async () => {
    const w = setup({}, info(BIG));
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(6 * S, { playing: true, center: [4, 0, 0] });
    await w.shown(6 * S);
    expect(w.states()).toHaveLength(2);
    w.show(7 * S, { center: [4, 0, 0] });
    await w.shown(7 * S);
    // a scrub fetches the map again, with the same box
    w.show(8 * S, { center: [4, 0, 0] });
    await w.shown(8 * S);
    expect(w.states()).toHaveLength(4);
    expect(cropOf(w.states()[2])).toEqual(cropOf(w.states()[0]));
    w.show(9 * S, { playing: true, center: [5, 0, 0] });
    await w.shown(9 * S);
    expect(cropOf(w.states().at(-1))).toEqual([-1, -6, -6, 11, 6, 6]);
  });

  it("draws the final map without following the playhead", async () => {
    const w = setup();
    w.show(null);
    await w.shown(null);
    w.show(null, { playing: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(w.states().map((c) => c.query.get("t"))).toEqual(["final"]);
    expect(w.deltas()).toHaveLength(0);
  });

  it("says why a request failed, draws no old map and tries again", async () => {
    let down = false;
    const w = setup({
      state: (c) => (down ? apiErrorResponse(500, "internal") : stateResponse(c)),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    down = true;
    w.show(6 * S);
    await vi.waitFor(() =>
      expect(w.statuses.at(-1)).toEqual({ state: "failed", code: "internal", mapNs: null }),
    );
    expect(w.renderer.clear_geometry_layer).toHaveBeenLastCalledWith(0);
    down = false;
    w.show(6 * S);
    await w.shown(6 * S);
  });

  it("keeps the map when deltas fail, and goes on from where it was", async () => {
    let down = true;
    const w = setup({
      deltas: () => (down ? apiErrorResponse(500, "internal") : new Response(new Uint8Array())),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(6 * S, { playing: true });
    await vi.waitFor(() =>
      // the page says of what time the picture is
      expect(w.statuses.at(-1)).toMatchObject({ state: "failed", code: "internal", mapNs: 5 * S }),
    );
    expect(w.renderer.clear_geometry_layer).not.toHaveBeenCalled();
    down = false;
    w.show(7 * S, { playing: true });
    await w.shown(7 * S);
    expect(w.deltas().at(-1)?.query.get("t0")).toBe(String(5 * S));
    expect(w.states()).toHaveLength(1);
  });

  it("changes no layer before the deltas of all layers are here", async () => {
    let answer: (r: Response) => void = () => {};
    const w = setup(
      {
        deltas: (c) =>
          c.query.get("lod") === "1"
            ? new Response(deltaBytes([6_000_000_000n, [[4000, 0, 0, 1]]]))
            : new Promise<Response>((resolve) => (answer = resolve)),
      },
      info(BIG),
    );
    const updates = () => w.tesselators.map((t) => t.update_input_bytes.mock.calls.length);
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(7 * S, { playing: true });
    await vi.waitFor(() => expect(w.deltas()).toHaveLength(2));
    await pause();
    expect(updates()).toEqual([0, 0]);
    // left before that, the map is still the one of the old time and needs no request
    w.show(5 * S);
    await pause();
    expect(w.states()).toHaveLength(2);
    expect(w.statuses.at(-1)).toMatchObject({ state: "shown", tNs: 5 * S, isCurrent: true });

    w.show(7 * S, { playing: true });
    await vi.waitFor(() => expect(w.deltas()).toHaveLength(4));
    answer(new Response(deltaBytes([6_000_000_000n, [[0, 0, 0, 1]]])));
    await w.shown(7 * S);
    expect(updates()).toEqual([1, 1]);
  });

  it("draws no half of a map when a layer takes no deltas", async () => {
    const w = setup(
      {
        deltas: () =>
          new Response(
            deltaBytes([
              6_000_000_000n,
              [
                [0, 0, 0, 1],
                [4000, 0, 0, 1],
              ],
            ]),
          ),
        state: (c) =>
          c.query.get("t") === String(7 * S) ? new Promise<Response>(() => {}) : stateResponse(c),
      },
      info(BIG),
    );
    w.show(5 * S);
    await w.shown(5 * S);
    w.renderer.clear_geometry_layer.mockClear();
    w.renderer.update_geometry_layer.mockImplementation((layer: number) => {
      if (layer === 1) throw new RangeError("too large");
    });
    w.show(7 * S, { playing: true });
    await vi.waitFor(() => expect(w.statuses.at(-1)).toEqual({ state: "loading" }));
    expect(new Set(w.renderer.clear_geometry_layer.mock.calls.map((c) => c[0]))).toEqual(
      new Set([0, 1]),
    );
  });

  it.each([
    ["the coarse map", 0, "height"],
    ["the crop box", 1, "height"],
    ["a bucket of the time mode", 2, "time"],
  ] as const)(
    "says that it loads while %s that did not fit is fetched again",
    async (_, refused, colorMode) => {
      let isRefused = false;
      const w = setup(
        { state: (c) => (isRefused ? new Promise<Response>(() => {}) : stateResponse(c)) },
        info(BIG),
      );
      w.show(5 * S, { colorMode });
      await w.shown(5 * S);
      w.renderer.update_geometry_layer.mockImplementation((layer: number) => {
        if (layer !== refused) return;
        isRefused = true;
        throw new RangeError("too large");
      });
      w.show(7 * S, { colorMode });
      await vi.waitFor(() => expect(isRefused).toBe(true));
      await pause();
      expect(w.statuses.at(-1)).toEqual({ state: "loading" });
    },
  );

  it("applies no deltas of a step that failed in another layer", async () => {
    let answer: (r: Response) => void = () => {};
    const w = setup(
      {
        deltas: (c) =>
          c.query.get("lod") === "1"
            ? apiErrorResponse(500, "internal")
            : new Promise<Response>((resolve) => (answer = resolve)),
      },
      info(BIG),
    );
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(7 * S, { playing: true });
    await vi.waitFor(() => expect(w.statuses.at(-1)).toMatchObject({ state: "failed" }));
    answer(new Response(deltaBytes([6_000_000_000n, [[0, 0, 0, 1]]])));
    await new Promise((r) => setTimeout(r, 10));
    for (const t of w.tesselators) expect(t.update_input_bytes).not.toHaveBeenCalled();
  });

  it("says that there is no map when the whole history is broken", async () => {
    const broken = info([], {
      levels: [],
      segments: [],
      validity: [{ t0_ns: S, t1_ns: 50 * S, valid: false, reason: "no_initial_full" }],
    });
    const w = setup({ state: () => invalid("no_initial_full", S, 50 * S) }, broken);
    for (const colorMode of ["height", "time"] as const) {
      w.show(null, { colorMode });
      await vi.waitFor(() =>
        expect(w.statuses.at(-1)).toMatchObject({ state: "invalid", reason: "no_initial_full" }),
      );
      w.send({ type: "source", sessionKey: "k", entry: "v", info: broken });
      w.statuses.length = 0;
    }
  });

  it("clears everything when it is hidden or gets another source", async () => {
    const w = setup({}, info(BIG));
    w.show(5 * S);
    await w.shown(5 * S);
    w.send({ type: "hide" });
    expect(w.renderer.clear_geometry_layer.mock.calls.map((c) => c[0] as number).sort()).toEqual([
      0, 1,
    ]);
    expect(w.renderer.remove_line_strip).toHaveBeenCalledTimes(12);
    const before = w.calls.length;
    w.show(6 * S);
    await new Promise((r) => setTimeout(r, 10));
    expect(w.calls).toHaveLength(before);
  });

  it("tells the time of the map that is drawn until the asked one is", async () => {
    let answer: () => void = () => {};
    const w = setup({
      state: (c) =>
        c.query.get("t") === String(50 * S)
          ? new Promise<Response>((resolve) => (answer = () => resolve(stateResponse(c))))
          : stateResponse(c),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    expect(w.statuses.at(-1)).toMatchObject({ isCurrent: true });
    w.show(50 * S);
    expect(w.statuses.at(-1)).toMatchObject({ state: "shown", tNs: 5 * S, isCurrent: false });
    await vi.waitFor(() => expect(w.states()).toHaveLength(2));
    answer();
    await w.shown(50 * S);
    expect(w.statuses.at(-1)).toMatchObject({ isCurrent: true });
  });

  it("counts a map as current while playing is a moment ahead of it", async () => {
    const w = setup({ deltas: () => new Promise<Response>(() => {}) });
    const lag = SCENE3D_SETTINGS.playbackLagS;
    w.show(5 * S);
    await w.shown(5 * S);
    w.show((5 + lag) * S, { playing: true });
    expect(w.statuses.at(-1)).toMatchObject({ tNs: 5 * S, isCurrent: true });
    w.show((5 + lag) * S + 1000, { playing: true });
    expect(w.statuses.at(-1)).toMatchObject({ tNs: 5 * S, isCurrent: false });
  });

  it.each([
    ["is awaited", () => new Promise<Response>(() => {}), "loading"],
    ["failed", () => apiErrorResponse(500, "internal"), "failed"],
  ] as const)(
    "tells the break again when the playhead returns to it while another map %s",
    async (_, other, between) => {
      const w = setup({
        state: (c) =>
          c.query.get("t") === String(20 * S) ? invalid("sequence_gap", 18 * S, 30 * S) : other(),
      });
      const broken = { state: "invalid", reason: "sequence_gap", t0Ns: 18 * S, t1Ns: 30 * S };
      w.show(20 * S);
      await vi.waitFor(() => expect(w.statuses.at(-1)).toEqual(broken));
      w.show(5 * S);
      await vi.waitFor(() => expect(w.statuses.at(-1)).toMatchObject({ state: between }));
      w.show(25 * S);
      await vi.waitFor(() => expect(w.statuses.at(-1)).toEqual(broken));
      // known from the first answer
      expect(w.states().map((c) => c.query.get("t"))).not.toContain(String(25 * S));
    },
  );

  describe("crop box that does not fit", () => {
    const inside = (w: ReturnType<typeof setup>) =>
      w
        .states()
        .filter((c) => c.query.get("crop_mode") === "inside")
        .map(edgeOf);
    /** Boxes with a longer edge than `limit.edge` have too many voxels. */
    const limited = (limit: { edge: number }) =>
      setup(
        {
          state: (c) =>
            stateResponse(c, {
              voxels:
                c.query.get("crop_mode") === "inside" && (edgeOf(c) ?? 0) > limit.edge
                  ? SCENE3D_SETTINGS.detailBudgetVoxels + 1
                  : 100,
            }),
        },
        info(BIG),
      );

    it("keeps its smaller edge while it stays, at most three halvings below the asked one", async () => {
      const limit = { edge: 6 };
      const w = limited(limit);
      w.show(5 * S);
      await w.shown(5 * S);
      w.show(6 * S);
      await w.shown(6 * S);
      expect(inside(w)).toEqual([12, 6, 6]);
      limit.edge = 0;
      w.show(7 * S);
      await w.shown(7 * S);
      expect(inside(w)).toEqual([12, 6, 6, 6, 3, 1.5]);
      expect(w.statuses.at(-1)).toMatchObject({ crop: null, isPartial: true });
      // not asked for again at the same place
      w.show(8 * S);
      await w.shown(8 * S);
      expect(inside(w)).toHaveLength(6);
      expect(w.statuses.at(-1)).toMatchObject({ crop: null, isPartial: true });
      expect(w.report).toHaveBeenCalledOnce();
    });

    it("has the asked edge again when it moves", async () => {
      const limit = { edge: 6 };
      const w = limited(limit);
      w.show(5 * S);
      await w.shown(5 * S);
      limit.edge = 12;
      w.show(6 * S, { playing: true, center: [4, 0, 0] });
      await w.shown(6 * S);
      expect(inside(w)).toEqual([12, 6, 12]);
      expect(w.statuses.at(-1)).toMatchObject({ crop: { min: [-2, -6, -6] } });
    });

    it("comes back after it was left out, once the robot moved on", async () => {
      const limit = { edge: 0 };
      const w = limited(limit);
      w.show(5 * S);
      await w.shown(5 * S);
      limit.edge = 12;
      w.show(6 * S, { playing: true, center: [4, 0, 0] });
      await w.shown(6 * S);
      expect(inside(w)).toHaveLength(4);
      w.show(7 * S, { playing: true, center: [5, 0, 0] });
      await w.shown(7 * S);
      expect(inside(w)).toEqual([12, 6, 3, 1.5, 12]);
      expect(w.statuses.at(-1)).toMatchObject({ isPartial: false });
    });
  });

  it("goes on with the newest request after one failed", async () => {
    let fail: () => void = () => {};
    const w = setup({
      state: (c) =>
        c.query.get("t") === String(5 * S)
          ? new Promise<Response>((r) => (fail = () => r(apiErrorResponse(409, "ingesting"))))
          : stateResponse(c),
    });
    w.show(5 * S, { playing: true });
    await vi.waitFor(() => expect(w.states()).toHaveLength(1));
    w.show(6 * S, { playing: true });
    fail();
    await w.shown(6 * S);
    expect(w.statuses.some((s) => s.state === "failed")).toBe(true);
  });

  it("asks again when the connection is lost while a map is read", async () => {
    let failures = 1;
    const w = setup({
      state: (c) =>
        failures-- > 0 ? brokenBody(new TypeError("network error")) : stateResponse(c),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    expect(w.states()).toHaveLength(2);
    expect(w.statuses.some((s) => s.state === "failed")).toBe(false);
    expect(w.report).not.toHaveBeenCalled();
  });

  it("gives a lost connection up after a few tries and says so", async () => {
    const w = setup({ state: () => brokenBody(new TypeError("network error")) });
    w.show(5 * S);
    await vi.waitFor(() =>
      expect(w.statuses.at(-1)).toEqual({ state: "failed", code: "network", mapNs: null }),
    );
    expect(w.states()).toHaveLength(1 + SCENE3D_SETTINGS.requestRetries);
  });

  it("asks once for what the server refuses", async () => {
    const w = setup({ state: () => apiErrorResponse(409, "ingesting") });
    w.show(5 * S);
    await vi.waitFor(() => expect(w.statuses.at(-1)).toMatchObject({ code: "ingesting" }));
    expect(w.states()).toHaveLength(1);
  });

  it("asks again for deltas after an error of the server", async () => {
    let failures = 1;
    const w = setup({
      deltas: () =>
        failures-- > 0 ? apiErrorResponse(503, "internal") : new Response(new Uint8Array()),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(6 * S, { playing: true });
    await w.shown(6 * S);
    expect([w.states().length, w.deltas().length]).toEqual([1, 2]);
  });

  it("does not ask again for a map nobody waits for any more", async () => {
    let fail: () => void = () => {};
    const w = setup({
      state: (c) =>
        c.query.get("t") === String(5 * S)
          ? new Promise<Response>((r) => (fail = () => r(apiErrorResponse(500, "internal"))))
          : stateResponse(c),
    });
    w.show(5 * S);
    await vi.waitFor(() => expect(w.states()).toHaveLength(1));
    w.show(6 * S);
    fail();
    await w.shown(6 * S);
    await pause();
    expect(w.states().map((c) => c.query.get("t"))).toEqual([String(5 * S), String(6 * S)]);
  });

  it("goes on with the newest request after an unexpected error, and says when it is over", async () => {
    let answer: () => void = () => {};
    const w = setup({
      state: (c) =>
        c.query.get("t") === String(5 * S)
          ? new Promise<Response>((r) => (answer = () => r(stateResponse(c))))
          : stateResponse(c),
    });
    const odd = new Error("odd");
    w.renderer.update_geometry_layer.mockImplementationOnce(() => {
      throw odd;
    });
    w.show(5 * S, { playing: true });
    await vi.waitFor(() => expect(w.states()).toHaveLength(1));
    w.show(6 * S, { playing: true });
    answer();
    await w.shown(6 * S);
    expect(w.report).toHaveBeenCalledWith(odd);
    expect(w.statuses).toContainEqual({ state: "failed", code: "unknown", mapNs: null });
    expect(w.recovered).toHaveBeenCalledOnce();
    expect(w.recovered.mock.invocationCallOrder[0]).toBeGreaterThan(
      w.report.mock.invocationCallOrder[0] as number,
    );
  });

  it("fetches the map again when deltas brought it over its budget", async () => {
    // one record of full blocks: 32 voxels each
    const added = SCENE3D_SETTINGS.coarseBudgetVoxels / 10;
    const many: Block[] = Array.from({ length: added / 32 }, (_, i) => [4 * i, 0, 0, 0xffffffff]);
    const start = { voxels: SCENE3D_SETTINGS.coarseBudgetVoxels - added };
    const w = setup({
      state: (c) => stateResponse(c, start),
      deltas: () => new Response(deltaBytes([6_000_000_000n, many])),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(6 * S, { playing: true });
    await w.shown(6 * S);
    expect(w.states()).toHaveLength(1);
    w.show(7 * S, { playing: true });
    await w.shown(7 * S);
    expect(w.states()).toHaveLength(2);
    expect(w.tesselators[0]?.update_input_bytes).toHaveBeenCalledOnce();
  });

  it.each([
    ["height", 0.02, "too_large"],
    ["height", 0.05, "no_level"],
    ["time", 0.05, "no_level"],
  ] as const)(
    "tells a level that may be missing from a map too large (%s, %d m before)",
    async (colorMode, resolution, code) => {
      const w = setup(
        {
          // the box at the recorded resolution is there
          state: (c) =>
            c.query.get("crop_mode") === "inside"
              ? stateResponse(c)
              : apiErrorResponse(400, "invalid_request"),
        },
        info(BIG, {
          segments: [
            { t0_ns: S, t1_ns: 50 * S, session: 6, resolution },
            { t0_ns: 50 * S, t1_ns: 100 * S + 1, session: 7, resolution: 0.02 },
          ],
        }),
      );
      w.show(5 * S, { colorMode });
      await vi.waitFor(() =>
        expect(w.statuses.at(-1)).toEqual({ state: "failed", code, mapNs: null }),
      );
      expect(w.report).toHaveBeenCalledTimes(code === "too_large" ? 1 : 0);
    },
  );

  it("reports a trap of the wasm module to the worker", async () => {
    const w = setup();
    const trap = new WebAssembly.RuntimeError("unreachable");
    w.renderer.update_geometry_layer.mockImplementation(() => {
      throw trap;
    });
    w.show(5 * S);
    await vi.waitFor(() => expect(w.report).toHaveBeenCalledWith(trap));
  });
});

describe("voxel module, height and distance colors", () => {
  it("tells the renderer which of the two to use", async () => {
    const w = setup();
    w.show(5 * S, { colorMode: "distance" });
    expect(w.setHeightColoring).toHaveBeenLastCalledWith(false);
    w.show(5 * S, { colorMode: "height" });
    expect(w.setHeightColoring).toHaveBeenLastCalledWith(true);
  });
});

describe("voxel module, time color mode", () => {
  const time = { colorMode: "time" } as const;
  /** A segment of 64 s: 32 buckets of about 2 s. */
  const hour = info(SMALL, {
    segments: [{ t0_ns: S, t1_ns: 64 * S, session: 7, resolution: 0.02 }],
    validity: [{ t0_ns: S, t1_ns: 64 * S, valid: true, reason: null }],
  });

  it("assigns time buckets to layers 2 and up in time color mode", async () => {
    const w = setup({}, hour);
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(64 * S - 1, time);
    await w.shown(64 * S - 1);
    const seen = w.states().slice(1);
    expect(seen).toHaveLength(32);
    const ranges = seen.map((c) => [c.query.get("seen_from"), c.query.get("seen_to")].map(Number));
    ranges.sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
    expect(ranges[0]).toEqual([0, 2]);
    expect(ranges[31]).toEqual([62, 64]);
    expect([...new Set(w.uploads())].sort((a, b) => a - b)).toEqual([
      0,
      ...Array.from({ length: 32 }, (_, i) => i + 2),
    ]);
    // they replace the layers of the height mode, each in a colour of its own
    expect(w.renderer.clear_geometry_layer).toHaveBeenCalledWith(0);
    const tints = w.renderer.set_geometry_layer_color.mock.calls
      .filter((c) => (c[0] as number) >= 2)
      .map((c) => String(c[1]));
    expect(new Set(tints).size).toBe(32);
  });

  it("asks only for the buckets that began, a few at a time", async () => {
    let running = 0;
    let most = 0;
    const w = setup(
      {
        state: async (c) => {
          most = Math.max(most, ++running);
          await new Promise((r) => setTimeout(r, 1));
          running--;
          return stateResponse(c);
        },
      },
      hour,
    );
    w.show(11 * S, time);
    await w.shown(11 * S);
    // the map is 10 s old: the buckets from 0, 2, 4, 6, 8 and 10 s
    expect(w.states()).toHaveLength(6);
    expect(most).toBeLessThanOrEqual(SCENE3D_SETTINGS.timeBucketRequests);
  });

  it("clears the buckets of a later time and goes back to the height mode", async () => {
    const w = setup({}, hour);
    w.show(11 * S, time);
    await w.shown(11 * S);
    w.show(3 * S, time);
    await w.shown(3 * S);
    const cleared = () => w.renderer.clear_geometry_layer.mock.calls.map((c) => c[0] as number);
    expect(cleared().sort((a, b) => a - b)).toEqual([4, 5, 6, 7]);
    w.show(3 * S);
    await vi.waitFor(() => expect(w.uploads().at(-1)).toBe(0));
    expect(cleared()).toContain(2);
    expect(cleared()).toContain(3);
  });

  it("asks for the final map at the time of its last update, which /state takes with a range", async () => {
    const w = setup(
      {
        state: (c) => {
          const response = stateResponse(c);
          if (c.query.get("t") === "final") {
            if (c.query.has("seen_from")) return apiErrorResponse(400, "invalid_request");
            response.headers.set("x-rde-t-ns", String(63 * S));
          }
          return response;
        },
      },
      hour,
    );
    w.show(null, time);
    await w.shown(null);
    const seen = w.states().filter((c) => c.query.has("seen_from"));
    expect(new Set(seen.map((c) => c.query.get("t")))).toEqual(new Set([String(63 * S)]));
  });

  it("takes a coarser level when the buckets do not fit", async () => {
    const w = setup({}, hour);
    let failures = 1;
    w.renderer.update_geometry_layer.mockImplementation(() => {
      if (failures-- > 0) throw new RangeError("too large");
    });
    w.show(3 * S, time);
    await w.shown(3 * S);
    expect(w.states().map((c) => c.query.get("lod"))).toEqual(["0", "0", "1", "1"]);
    expect(w.report).not.toHaveBeenCalled();
  });

  it("does not fetch the buckets again while playing, but once it stops", async () => {
    const w = setup({}, hour);
    w.show(3 * S, time);
    await w.shown(3 * S);
    const now = vi.spyOn(performance, "now");
    const start = performance.now();
    // however long it plays
    for (const at of [4, 6, 40]) {
      now.mockReturnValue(start + at * 60_000);
      w.show(at * S, { ...time, playing: true });
      await pause();
    }
    expect(w.states()).toHaveLength(2);
    expect(w.deltas()).toHaveLength(0);
    // the picture is still the one of 3 s
    expect(w.statuses.at(-1)).toMatchObject({ tNs: 3 * S, isCurrent: false });
    w.show(6 * S, time);
    await w.shown(6 * S);
    expect(w.statuses.at(-1)).toMatchObject({ isCurrent: true });
    // the map is 5 s old: the buckets from 0, 2 and 4 s
    expect(w.states()).toHaveLength(2 + 3);
  });
});

describe("voxel module, voxel detail", () => {
  const asked = (w: ReturnType<typeof setup>, from = 0) =>
    w
      .states()
      .slice(from)
      .map((c) => [c.query.get("lod"), c.query.get("crop_mode")])
      .sort();
  const last = (w: ReturnType<typeof setup>) => w.statuses.at(-1);

  it("draws the downsampled map without a box, also when the full one fits", async () => {
    const w = setup();
    w.show(5 * S, { detail: "downsampled" });
    await w.shown(5 * S);
    expect(asked(w)).toEqual([["1", null]]);
    expect(last(w)).toMatchObject({ lod: 1, crop: null, isPartial: false });
  });

  it("adds the box of full detail around the robot when asked", async () => {
    const w = setup();
    w.show(5 * S, { detail: "near" });
    await w.shown(5 * S);
    expect(asked(w)).toEqual([
      ["0", "inside"],
      ["1", "outside"],
    ]);
  });

  it("fetches the map again when the detail changes", async () => {
    const w = setup();
    w.show(5 * S, { detail: "downsampled" });
    await w.shown(5 * S);
    w.show(5 * S, { detail: "full" });
    await vi.waitFor(() => expect(last(w)).toMatchObject({ state: "shown", lod: 0 }));
    expect(asked(w, 1)).toEqual([["0", null]]);
  });

  it("asks for downsampled time buckets", async () => {
    const w = setup();
    w.show(50 * S, { detail: "near", colorMode: "time" });
    await w.shown(50 * S);
    expect(new Set(w.states().map((c) => c.query.get("lod")))).toEqual(new Set(["1"]));
  });

  it("compares with the final map of the same detail", async () => {
    const w = setup();
    const finals = () =>
      w
        .states()
        .filter((c) => c.query.get("t") === "final")
        .map((c) => c.query.get("lod"));
    w.show(5 * S, { detail: "downsampled", compareFinal: true });
    await w.shown(5 * S);
    await vi.waitFor(() => expect(finals()).toEqual(["1"]));
    w.show(5 * S, { detail: "full", compareFinal: true });
    await vi.waitFor(() => expect(finals()).toEqual(["1", "0"]));
  });

  it("tells the level of a picked voxel", async () => {
    const w = setup({
      state: (c) =>
        new Response(fullBytes([0, 0, 0, 1]).buffer as ArrayBuffer, {
          headers: stateResponse(c).headers,
        }),
    });
    w.show(5 * S, { detail: "downsampled" });
    await w.shown(5 * S);
    w.send({ type: "pick", id: 1, ndc: [0.04, 0.04] });
    await vi.waitFor(() => expect(w.picks).toHaveLength(1));
    expect(w.picks[0]?.hit).toMatchObject({ resolution: 0.08, lod: 1 });
  });
});

describe("voxel module, picking", () => {
  /** A map with the voxel at the origin, at full detail. */
  const state = (c: FetchCall) => {
    const answer = stateResponse(c);
    return new Response(fullBytes([0, 0, 0, 1]).buffer as ArrayBuffer, { headers: answer.headers });
  };
  /** Through the middle of the voxels at x = y = 0. */
  const AT: [number, number] = [0.01, 0.01];

  /** The number of the map the module last said it draws. */
  const mapOf = (w: ReturnType<typeof setup>) => {
    const status = w.statuses.findLast((s) => s.state === "shown");
    return status?.state === "shown" ? status.map : null;
  };

  async function pick(w: ReturnType<typeof setup>, ndc = AT) {
    const before = w.picks.length;
    w.send({ type: "pick", id: before + 1, ndc });
    await vi.waitFor(() => expect(w.picks).toHaveLength(before + 1));
    return w.picks.at(-1)!;
  }

  it("a delta changes what is hit", async () => {
    const w = setup({
      state,
      deltas: () => new Response(deltaBytes([6_000_000_000n, [[0, 0, 10, 1]]])),
    });
    w.show(5 * S);
    await w.shown(5 * S);
    expect(await pick(w)).toEqual({
      type: "picked",
      id: 1,
      hit: {
        center: [0.01, 0.01, 0.01],
        resolution: 0.02,
        lod: 0,
        atNs: 5_000_000_000n,
        mapNs: 5 * S,
        map: mapOf(w),
      },
    });
    w.show(6 * S, { playing: true });
    await w.shown(6 * S);
    const { hit } = await pick(w);
    expect(hit).toMatchObject({ atNs: 6_000_000_000n, mapNs: 6 * S });
    expect(hit?.center[2]).toBeCloseTo(0.21, 9);
  });

  it("gives no hit beside the map, without a map and after it was cleared", async () => {
    const w = setup({ state });
    expect((await pick(w)).hit).toBeNull();
    w.show(5 * S);
    await w.shown(5 * S);
    expect((await pick(w, [0.5, 0.5])).hit).toBeNull();
    w.send({ type: "hide" });
    expect((await pick(w)).hit).toBeNull();
  });

  it("answers for the map that is drawn while the asked one is on its way", async () => {
    let release = () => {};
    const slow = new Promise<void>((r) => (release = r));
    const w = setup({
      state: async (c) => {
        if (c.query.get("t") === String(9 * S)) await slow;
        return state(c);
      },
    });
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(9 * S);
    await vi.waitFor(() => expect(w.states()).toHaveLength(2));
    expect((await pick(w)).hit).toMatchObject({ atNs: 5_000_000_000n, mapNs: 5 * S });
    release();
    await w.shown(9 * S);
    expect((await pick(w)).hit).toMatchObject({ mapNs: 9 * S });
  });

  it("gives every other drawn map another number, which a picked voxel carries", async () => {
    const w = setup({ state });
    w.show(5 * S);
    await w.shown(5 * S);
    const seen = [mapOf(w)];
    /** The number after the next map, which must be a new one. */
    const next = async (tNs: number, more: Partial<VoxelShow> = {}) => {
      const before = w.statuses.length;
      w.show(tNs, more);
      await vi.waitFor(() => expect(w.statuses.length).toBeGreaterThan(before));
      await vi.waitFor(() => expect(mapOf(w)).not.toBe(seen.at(-1)));
      expect((await pick(w)).hit?.map).toBe(mapOf(w));
      seen.push(mapOf(w));
    };
    // deltas, a fetch of another time, another crop box and another colour mode at that time
    await next(6 * S, { playing: true });
    await next(20 * S);
    await next(20 * S, { cropEdgeM: 6 });
    await next(20 * S, { cropEdgeM: 6, colorMode: "time" });
    expect(new Set(seen).size).toBe(5);
  });

  it("probes the final map at the time of its last update, without another request", async () => {
    const w = setup({ state });
    w.show(null);
    await w.shown(null);
    const before = w.calls.length;
    expect((await pick(w)).hit).toMatchObject({ atNs: BigInt(100 * S), mapNs: null });
    expect(w.calls).toHaveLength(before);
  });

  it("probes a map that ends in a break just before its last update", async () => {
    const end = 100 * S;
    const w = setup(
      { state },
      info(SMALL, {
        validity: [{ t0_ns: S, t1_ns: end, valid: false, reason: "sequence_gap" }],
        segments: [{ t0_ns: S, t1_ns: end, session: 7, resolution: 0.02 }],
      }),
    );
    w.show(null);
    await w.shown(null);
    expect((await pick(w)).hit).toMatchObject({ atNs: BigInt(end) - 1n });
  });

  it("answers at once with the drawn map while the final one is slow", async () => {
    let release = () => {};
    const slow = new Promise<void>((r) => (release = r));
    const w = setup({
      state: async (c) => {
        if (c.query.get("t") === "final") await slow;
        return state(c);
      },
    });
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(null);
    await vi.waitFor(() => expect(w.states()).toHaveLength(2));
    const { hit } = await pick(w);
    expect(hit).toMatchObject({ mapNs: 5 * S, map: mapOf(w) });
    release();
    await w.shown(null);
    expect(mapOf(w)).not.toBe(hit?.map);
  });
});

describe("scene incomplete handling", () => {
  const span = (from: number, to: number, reason: string | null = null) => ({
    t0_ns: from * S,
    t1_ns: to * S,
    valid: reason === null,
    reason,
  });
  const gappy = info(SMALL, {
    validity: [span(1, 18), span(18, 30, "sequence_gap"), span(30, 101)],
  });

  // the server of this test answers every time: the intervals of the info alone clear the map
  it("clears the voxel layers when the playhead enters an invalid interval", async () => {
    const w = setup({}, gappy);
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(20 * S);
    await vi.waitFor(() =>
      expect(w.statuses.at(-1)).toEqual({
        state: "invalid",
        reason: "sequence_gap",
        t0Ns: 18 * S,
        t1Ns: 30 * S,
      }),
    );
    expect(w.renderer.clear_geometry_layer).toHaveBeenLastCalledWith(0);
    expect(w.states()).toHaveLength(1);
  });

  it("fetches state again when the playhead leaves it", async () => {
    const w = setup({}, gappy);
    w.show(20 * S, { playing: true });
    await vi.waitFor(() => expect(w.statuses.at(-1)).toMatchObject({ state: "invalid" }));
    expect(w.states()).toHaveLength(0);
    w.show(30 * S, { playing: true });
    await w.shown(30 * S);
    expect(w.states().map((c) => c.query.get("t"))).toEqual([String(30 * S)]);
    expect(w.uploads()).toEqual([0]);
  });

  it("knows the time before the first voxel message without a request", async () => {
    const w = setup({}, gappy);
    w.show(S / 2);
    await vi.waitFor(() =>
      expect(w.statuses.at(-1)).toMatchObject({ state: "invalid", reason: "no_initial_full" }),
    );
    expect(w.calls).toHaveLength(0);
  });

  it("clears at once when the playhead plays into a gap while deltas are on their way", async () => {
    let answer: (r: Response) => void = () => {};
    const held = new Promise<Response>((resolve) => (answer = resolve));
    const w = setup({ deltas: () => held }, gappy);
    w.show(5 * S);
    await w.shown(5 * S);
    w.show(10 * S, { playing: true });
    await vi.waitFor(() => expect(w.deltas().length).toBeGreaterThan(0));
    w.show(20 * S, { playing: true });
    await vi.waitFor(() =>
      expect(w.statuses.at(-1)).toMatchObject({ state: "invalid", reason: "sequence_gap" }),
    );
    expect(w.renderer.clear_geometry_layer).toHaveBeenLastCalledWith(0);
    // the late answer of the stopped work changes nothing
    answer(new Response(deltaBytes([9_000_000_000n, [[0, 0, 0, 1]]])));
    await pause();
    expect(w.statuses.at(-1)).toMatchObject({ state: "invalid" });
    for (const t of w.tesselators) expect(t.update_input_bytes).not.toHaveBeenCalled();
  });
});

describe("voxel module, compare mode", () => {
  /** The layer of the final map, after those of the time buckets. */
  const FINAL = 2 + SCENE3D_SETTINGS.timeBuckets;
  const on = { compareFinal: true };

  type Setup = ReturnType<typeof setup>;
  const finals = (w: Setup) => w.states().filter((c) => c.query.get("t") === "final");
  /** Whether a layer was last set to be seen. */
  const isSeen = (w: Setup, layer: number) =>
    (w.renderer.set_geometry_layer_visible.mock.calls as unknown[][]).findLast(
      (c) => c[0] === layer,
    )?.[1];
  const cleared = (w: Setup) =>
    (w.renderer.clear_geometry_layer.mock.calls as unknown[][]).map((c) => c[0]);
  /** Makes uploads of the layers `full` takes throw as they do when the vertex buffer is full. */
  const fillUp = (w: Setup, full: (layer: number) => boolean) =>
    (w.renderer.update_geometry_layer as ReturnType<typeof vi.fn>).mockImplementation(
      (layer: number) => {
        if (full(layer)) throw new RangeError("too large");
      },
    );
  const drawnFinal = (w: Setup) =>
    vi.waitFor(() => {
      expect(w.uploads()).toContain(FINAL);
      expect(isSeen(w, FINAL)).toBe(true);
    });

  it("draws the final map translucent in compare mode", async () => {
    const w = setup();
    w.show(5 * S, on);
    await w.shown(5 * S);
    await drawnFinal(w);
    expect(finals(w).map((c) => c.url)).toEqual([
      "/api/v1/sessions/k/voxels/v/state?t=final&lod=0",
    ]);
    expect(w.renderer.set_geometry_layer_opacity.mock.calls).toEqual([
      [FINAL, SCENE3D_SETTINGS.compareOpacity],
    ]);
    // the map of the playhead stays beside it, opaque
    expect(w.uploads().filter((layer) => layer === 0)).toHaveLength(1);
    // the final map is not picked
    expect(w.layers.grids()).toHaveLength(1);
    expect(w.compares).toEqual([]);
  });

  it("asks for the final map once", async () => {
    const w = setup();
    w.show(5 * S, on);
    w.show(6 * S, on);
    await w.shown(6 * S);
    await drawnFinal(w);
    w.show(8 * S, { ...on, playing: true });
    await w.shown(8 * S);
    w.show(50 * S, on);
    await w.shown(50 * S);
    w.show(50 * S, { ...on, colorMode: "time" });
    await w.shown(50 * S);
    expect(finals(w).filter((c) => !c.query.has("seen_from"))).toHaveLength(1);
    expect(w.uploads().filter((layer) => layer === FINAL)).toHaveLength(1);
  });

  it("removes the final map when compare mode is turned off", async () => {
    const w = setup();
    w.show(5 * S, on);
    await drawnFinal(w);
    w.show(5 * S);
    expect(cleared(w)).toContain(FINAL);
    w.show(5 * S, on);
    await vi.waitFor(() => expect(finals(w)).toHaveLength(2));
  });

  it("draws no final map over the final map itself", async () => {
    const w = setup();
    w.show(null, on);
    await w.shown(null);
    await pause();
    expect(w.uploads()).not.toContain(FINAL);
    expect(w.states()).toHaveLength(1);
    w.show(5 * S, on);
    await drawnFinal(w);
    w.show(null, on);
    expect(cleared(w)).toContain(FINAL);
  });

  it("hides the final map while there is no map of the playhead", async () => {
    const w = setup({
      state: (c) =>
        c.query.get("t") === String(20 * S)
          ? invalid("sequence_gap", 18 * S, 30 * S)
          : stateResponse(c),
    });
    w.show(5 * S, on);
    await drawnFinal(w);
    w.show(20 * S, on);
    await vi.waitFor(() => expect(w.statuses.at(-1)).toMatchObject({ state: "invalid" }));
    expect(isSeen(w, FINAL)).toBe(false);
    w.show(40 * S, on);
    await w.shown(40 * S);
    expect(isSeen(w, FINAL)).toBe(true);
    expect(finals(w)).toHaveLength(1);
  });

  it("turns compare mode off with a message when the final map does not fit", async () => {
    const w = setup();
    fillUp(w, (layer) => layer === FINAL);
    w.show(5 * S, on);
    await w.shown(5 * S);
    await vi.waitFor(() => expect(w.compares).toEqual(["too_large"]));
    w.show(6 * S, on);
    await w.shown(6 * S);
    expect(finals(w)).toHaveLength(1);
    expect(w.layers.grids().length).toBeGreaterThan(0);
    // turned off and on, it is tried again
    w.show(6 * S);
    expect(w.compares).toEqual(["too_large", null]);
    w.show(6 * S, on);
    await vi.waitFor(() => expect(finals(w)).toHaveLength(2));
  });

  it("gives up the final map before the map of the playhead", async () => {
    const w = setup({}, info(BIG));
    w.show(5 * S, on);
    await w.shown(5 * S);
    await drawnFinal(w);
    // from now on there is no room for both
    let hasFinal = true;
    w.renderer.clear_geometry_layer.mockImplementation(((layer: number) => {
      if (layer === FINAL) hasFinal = false;
    }) as () => void);
    fillUp(w, (layer) => layer !== FINAL && hasFinal);
    w.show(50 * S, on);
    await w.shown(50 * S);
    expect(w.compares).toEqual(["too_large"]);
    expect(cleared(w)).toContain(FINAL);
    // the map of the playhead keeps its level and the whole box
    expect(w.statuses.at(-1)).toMatchObject({ lod: 1, isPartial: false });
    const asked = w.states().filter((c) => c.query.get("t") === String(50 * S));
    expect(edgeOf(asked.findLast((c) => c.query.get("crop_mode") === "inside"))).toBe(12);
    expect(w.report).not.toHaveBeenCalled();
  });

  it("gives up the final map when a delta does not fit beside it", async () => {
    const w = setup({
      deltas: () => new Response(deltaBytes([6_000_000_000n, [[0, 0, 0, 7]]])),
    });
    w.show(5 * S, on);
    await w.shown(5 * S);
    await drawnFinal(w);
    let hasFinal = true;
    w.renderer.clear_geometry_layer.mockImplementation(((layer: number) => {
      if (layer === FINAL) hasFinal = false;
    }) as () => void);
    fillUp(w, (layer) => layer !== FINAL && hasFinal);
    w.show(7 * S, { ...on, playing: true });
    await w.shown(7 * S);
    expect(w.compares).toEqual(["too_large"]);
  });

  it("gives up the final map when the time buckets do not fit beside it", async () => {
    const w = setup();
    w.show(5 * S, on);
    await drawnFinal(w);
    let hasFinal = true;
    w.renderer.clear_geometry_layer.mockImplementation(((layer: number) => {
      if (layer === FINAL) hasFinal = false;
    }) as () => void);
    fillUp(w, (layer) => layer !== FINAL && hasFinal);
    w.show(50 * S, { ...on, colorMode: "time" });
    await w.shown(50 * S);
    expect(w.statuses.at(-1)).toMatchObject({ lod: 0 });
    expect(w.compares).toEqual(["too_large"]);
  });

  it("takes a coarser level for a final map over the budget", async () => {
    const w = setup({
      state: (c) =>
        stateResponse(c, {
          voxels:
            c.query.get("t") === "final" && c.query.get("lod") === "0"
              ? SCENE3D_SETTINGS.coarseBudgetVoxels + 1
              : 100,
        }),
    });
    w.show(5 * S, on);
    await drawnFinal(w);
    expect(finals(w).map((c) => c.query.get("lod"))).toEqual(["0", "1"]);
    expect(w.compares).toEqual([]);
  });

  it("says why when the final map cannot be had, and does not ask again", async () => {
    for (const [answer, problem] of [
      [() => invalid("sequence_gap", 90 * S, 100 * S), "invalid"],
      [() => apiErrorResponse(500, "internal"), "internal"],
      [() => apiErrorResponse(400, "invalid_request"), "too_large"],
    ] as const) {
      const w = setup({
        state: (c) => (c.query.get("t") === "final" ? answer() : stateResponse(c)),
      });
      w.show(5 * S, on);
      await w.shown(5 * S);
      await vi.waitFor(() => expect(w.compares).toEqual([problem]));
      const asked = finals(w).length;
      w.show(6 * S, on);
      await w.shown(6 * S);
      expect(finals(w)).toHaveLength(asked);
    }
  });

  it("drops the final map with its source", async () => {
    const w = setup();
    w.show(5 * S, on);
    await drawnFinal(w);
    w.send({ type: "hide" });
    expect(cleared(w)).toContain(FINAL);
  });
});
