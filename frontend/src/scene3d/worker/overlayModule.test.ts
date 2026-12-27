import { beforeEach, describe, expect, it, vi } from "vitest";
import { arrowResponse, arrowTable, f64, i64, u32 } from "../../test/arrow";
import { fakeR3v } from "../../test/fakeR3v";
import { apiErrorResponse, mockFetch, type FetchCall } from "../../test/fetchMock";
import type { SceneOverlays } from "../../model/generated/SceneOverlays";
import { viridis } from "../colors";
import { SCENE3D_SETTINGS } from "../config";
import type { OverlayRequest, OverlayStatus } from "../overlays/messages";
import { FLAT_COLOR, GRAY } from "../overlays/strips";
import type { Vec3 } from "../protocol";
import { rosToWorld, rotate } from "../robot/transform";
import { VoxelLayers } from "./layers";
import { overlayModule } from "./overlayModule";
import type { LineDescription, MarkersDescription } from "./rendererApi";

const S = 1e9;
const POSE = "GET /api/v1/sessions/k/scene/pose";
const OVERLAYS = "GET /api/v1/sessions/k/scene/overlays";
const RED: Vec3 = [1, 0, 0];
const GREEN: Vec3 = [0, 1, 0];
const COLORS = {
  goals: { goal: RED, other_goal: GREEN },
  paths: { plan: [RED], other_plan: [GREEN] },
};

/** Poses at 1 to 4 s at x = 1 to 4; the track breaks between the second and the third. */
const track = () =>
  arrowResponse(
    arrowTable({
      t_ns: i64([S, 2 * S, 3 * S, 4 * S]),
      x: f64([1, 2, 3, 4]),
      y: f64([2, 2, 2, 2]),
      z: f64([0.5, 0.5, 0.5, 0.5]),
      c: f64([10, null, 20, 30]),
      segment: u32([0, 0, 1, 1]),
    }),
  );

/** A goal and a planned path that both say the time they are asked for, as x in seconds. */
const at = (c: FetchCall): SceneOverlays => {
  const t = Number(c.query.get("t"));
  return {
    goals: [{ entry: "goal", t_ns: t, x: t / S, y: 1, z: 0.5, yaw: 0 }],
    paths: [
      {
        entry: "plan",
        t_ns: t,
        points: [
          [t / S, 0, 0],
          [t / S, 1, 0],
        ],
      },
    ],
  };
};

type Answer = (c: FetchCall) => Response | Promise<Response>;

function setup(
  routes: { pose?: Answer; overlays?: Answer } = {},
  source: { color?: string | null; poseEntry?: string | null } = {},
) {
  const fake = fakeR3v();
  const statuses: OverlayStatus[] = [];
  const report = vi.fn();
  const recovered = vi.fn();
  const invalidate = vi.fn();
  const { calls } = mockFetch({
    [POSE]: routes.pose ?? track,
    [OVERLAYS]: routes.overlays ?? ((c) => Response.json(at(c))),
  });
  const module = overlayModule({
    r3v: fake.r3v,
    renderer: fake.renderer,
    layers: new VoxelLayers(fake.r3v, fake.renderer),
    setHeightColoring: vi.fn(),
    setLevelHeight: vi.fn(),
    invalidate,
    send: (s) => statuses.push(s as OverlayStatus),
    report,
    recovered,
    viewProj: () => [],
  });
  const send = (r: OverlayRequest) => module.handle(r);
  const sendSource = () =>
    send({
      type: "source",
      sessionKey: "k",
      poseEntry: source.poseEntry === undefined ? "robot_pose" : source.poseEntry,
      color: source.color ?? null,
      window: { t0_ns: S, t1_ns: 4 * S + 1 },
      colors: COLORS,
    });
  sendSource();
  const show = (
    tNs: number | null,
    more: { playing?: boolean; showPath?: boolean; showMarkers?: boolean } = {},
  ) => send({ type: "show", tNs, playing: false, showPath: true, showMarkers: true, ...more });
  const told = (status: Partial<OverlayStatus>) =>
    vi.waitFor(() => expect(statuses.at(-1)).toMatchObject(status));
  /** The line strips in the picture. */
  const lines = () => {
    const now = new Map<number, LineDescription>();
    const { create_line_strip, update_line_strip, remove_line_strip } = fake.renderer;
    const calls = [
      ...create_line_strip.mock.calls.map((c, i) => ({
        order: create_line_strip.mock.invocationCallOrder[i] as number,
        apply: () =>
          now.set(
            create_line_strip.mock.results[i]?.value as number,
            (c as unknown[])[0] as LineDescription,
          ),
      })),
      ...update_line_strip.mock.calls.map((c, i) => ({
        order: update_line_strip.mock.invocationCallOrder[i] as number,
        apply: () => now.set((c as unknown[])[0] as number, (c as unknown[])[1] as LineDescription),
      })),
      ...remove_line_strip.mock.calls.map((c, i) => ({
        order: remove_line_strip.mock.invocationCallOrder[i] as number,
        apply: () => now.delete((c as unknown[])[0] as number),
      })),
    ];
    calls.sort((a, b) => a.order - b.order).forEach((c) => c.apply());
    return [...now.values()];
  };
  /** The planned paths are the strips that start at y = 0 of the map. */
  const planned = () => lines().filter((l) => Math.round((l.points[0] as Vec3)[2]) === 0);
  const driven = () => lines().filter((l) => Math.round((l.points[0] as Vec3)[2]) === -2);
  /** The sets of markers in the picture. */
  const markers = () => {
    const now = new Map<number, MarkersDescription>();
    const { create_markers, update_markers, remove_markers } = fake.renderer;
    const calls = [
      ...create_markers.mock.calls.map((c, i) => ({
        order: create_markers.mock.invocationCallOrder[i] as number,
        apply: () =>
          now.set(
            create_markers.mock.results[i]?.value as number,
            (c as unknown[])[0] as MarkersDescription,
          ),
      })),
      ...update_markers.mock.calls.map((c, i) => ({
        order: update_markers.mock.invocationCallOrder[i] as number,
        apply: () =>
          now.set((c as unknown[])[0] as number, (c as unknown[])[1] as MarkersDescription),
      })),
      ...remove_markers.mock.calls.map((c, i) => ({
        order: remove_markers.mock.invocationCallOrder[i] as number,
        apply: () => now.delete((c as unknown[])[0] as number),
      })),
    ];
    calls.sort((a, b) => a.order - b.order).forEach((c) => c.apply());
    return [...now.values()];
  };
  const of_ = (end: string) => calls.filter((c) => c.path.endsWith(end));
  return {
    ...fake,
    statuses,
    report,
    recovered,
    send,
    sendSource,
    show,
    told,
    lines,
    planned,
    driven,
    markers,
    of_,
  };
}

const pause = (ms = 10) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => void vi.restoreAllMocks());

describe("overlay module", () => {
  it("converts ROS positions to the renderer world", async () => {
    const w = setup();
    w.show(2 * S);
    await w.told({ path: 4, goals: 1, paths: 1, tNs: 2 * S });
    expect(w.driven().map((l) => l.points)).toEqual([
      [rosToWorld([1, 2, 0.5]), rosToWorld([2, 2, 0.5])],
      [rosToWorld([3, 2, 0.5]), rosToWorld([4, 2, 0.5])],
    ]);
    expect(w.planned()[0]?.points).toEqual([rosToWorld([2, 0, 0]), rosToWorld([2, 1, 0])]);
    expect(w.of_("/pose")[0]?.query.get("max_points")).toBe(String(SCENE3D_SETTINGS.maxPathPoints));
    expect(w.of_("/overlays")[0]?.query.get("pose_entry")).toBe("robot_pose");
  });

  it("colours the driven path by the field, and by its topic a planned path", async () => {
    const w = setup({}, { color: "battery.level" });
    w.show(2 * S);
    await w.told({ path: 4, paths: 1 });
    expect(w.of_("/pose")[0]?.query.get("color")).toBe("battery.level");
    expect(w.driven().map((l) => l.colors)).toEqual([
      [viridis(0), GRAY],
      [viridis(0.5), viridis(1)],
    ]);
    expect(w.planned()[0]?.colors).toEqual([RED]);
    const flat = setup();
    flat.show(2 * S);
    await flat.told({ path: 4 });
    expect(flat.of_("/pose")[0]?.query.has("color")).toBe(false);
    expect(flat.driven()[0]?.colors).toEqual([FLAT_COLOR]);
  });

  it("colours the driven path by Time without asking for it", async () => {
    const w = setup({}, { color: "@time" });
    w.show(2 * S);
    await w.told({ path: 4 });
    expect(w.of_("/pose")[0]?.query.has("color")).toBe(false);
    expect(w.driven()[0]?.colors).toEqual([viridis(0), viridis(1 / 3)]);
  });

  it("draws all goals as one batch", async () => {
    const goals = [
      { entry: "goal", t_ns: S, x: 2, y: 1, z: 0.5, yaw: 0 },
      { entry: "other_goal", t_ns: S, x: 3, y: 4, z: Number.NaN, yaw: Math.PI / 2 },
      // no place to draw it at (NaN arrives as null)
      { entry: "goal", t_ns: S, x: Number.NaN, y: 4, z: 0, yaw: 0 },
    ];
    const w = setup({ overlays: () => Response.json({ goals, paths: [] }) });
    w.show(2 * S);
    await w.told({ goals: 2 });
    expect(w.renderer.create_markers).toHaveBeenCalledTimes(1);
    expect(w.renderer.upload_asset).not.toHaveBeenCalled();
    const [set] = w.markers();
    expect(set).toMatchObject({ shape: "arrow", scales: [1], colors: [RED, GREEN] });
    const round = (v: ArrayLike<number>) => Array.from(v, (n) => Math.round(n * 100) / 100);
    // resting on the goal
    expect((set?.positions as Vec3[]).map(round)).toEqual([
      round(rosToWorld([2, 1, 0.7])),
      round(rosToWorld([3, 4, 0.2])),
    ]);
    // the arrow, which points along +X, has the heading of the goal
    const headings = (set?.orientations as [number, number, number, number][]).map((q) =>
      round(rotate(q, [1, 0, 0])),
    );
    expect(headings).toEqual([round(rosToWorld([1, 0, 0])), round(rosToWorld([0, 1, 0]))]);
  });

  it("removes the markers when showMarkers is turned off", async () => {
    const w = setup();
    w.show(2 * S);
    await w.told({ goals: 1 });
    expect(w.markers()).toHaveLength(1);
    w.show(2 * S, { showMarkers: false });
    await w.told({ goals: 0, paths: 1 });
    expect(w.renderer.remove_markers).toHaveBeenCalledWith(0);
    expect(w.markers()).toEqual([]);
    w.show(2 * S);
    await w.told({ goals: 1 });
    expect(w.markers()).toHaveLength(1);
    expect(w.of_("/overlays")).toHaveLength(1);
  });

  it("updates the batch of goals instead of creating one per time", async () => {
    const w = setup();
    w.show(2 * S);
    await w.told({ tNs: 2 * S });
    w.show(3 * S);
    await w.told({ tNs: 3 * S });
    expect(w.renderer.create_markers).toHaveBeenCalledTimes(1);
    expect(w.renderer.update_markers).toHaveBeenCalled();
    w.send({ type: "hide" });
    expect(w.markers()).toEqual([]);
  });

  it("shows the planned path of the playhead time and replaces it when the time moves", async () => {
    const w = setup();
    w.show(2 * S);
    await w.told({ tNs: 2 * S });
    w.show(3 * S);
    await w.told({ tNs: 3 * S });
    expect(w.planned()).toHaveLength(1);
    expect(w.planned()[0]?.points).toEqual([rosToWorld([3, 0, 0]), rosToWorld([3, 1, 0])]);
    w.show(null);
    await w.told({ goals: 0, paths: 0, tNs: null });
    expect(w.planned()).toEqual([]);
    expect(w.markers()).toEqual([]);
    // the driven path is of the whole session
    expect(w.driven()).toHaveLength(2);
  });

  it("draws nothing and reports no error when the overlays lists are empty", async () => {
    const empty = () => Response.json({ goals: [], paths: [] });
    const none = () =>
      arrowResponse(
        arrowTable({
          t_ns: i64([]),
          x: f64([]),
          y: f64([]),
          z: f64([]),
          c: f64([]),
          segment: u32([]),
        }),
      );
    const w = setup({ overlays: empty, pose: none });
    w.show(2 * S);
    await w.told({ path: 0, goals: 0, paths: 0, tNs: 2 * S, loading: false, failed: null });
    expect(w.renderer.create_line_strip).not.toHaveBeenCalled();
    expect(w.renderer.create_markers).not.toHaveBeenCalled();
    expect(w.report).not.toHaveBeenCalled();
  });

  it("asks for no track without a pose topic, and still for the overlays", async () => {
    const w = setup({}, { poseEntry: null });
    w.show(2 * S);
    await w.told({ path: 0, goals: 1, tNs: 2 * S, loading: false });
    expect(w.of_("/pose")).toEqual([]);
    expect(w.of_("/overlays")[0]?.query.get("pose_entry")).toBe("");
  });

  it("updates the same line strip instead of creating one per frame", async () => {
    const w = setup();
    for (const s of [2, 3, 4]) {
      w.show(s * S);
      await w.told({ tNs: s * S });
    }
    // two stretches of the driven path and one planned path
    expect(w.renderer.create_line_strip).toHaveBeenCalledTimes(3);
    // only the planned path moves: the driven path is not uploaded again
    expect(w.renderer.update_line_strip.mock.calls.map((c) => (c as unknown[])[0])).toEqual([2, 2]);
    expect(w.of_("/pose")).toHaveLength(1);
  });

  it("removes the line strip when the path is hidden", async () => {
    const w = setup();
    w.show(2 * S);
    await w.told({ path: 4, paths: 1 });
    w.show(2 * S, { showPath: false });
    await w.told({ path: 0, paths: 0, goals: 1 });
    expect(w.renderer.remove_line_strip).toHaveBeenCalledTimes(3);
    expect(w.lines()).toEqual([]);
    w.show(2 * S);
    await w.told({ path: 4, paths: 1 });
    expect(w.of_("/pose")).toHaveLength(1);
  });

  it("removes everything on hide and on a new source", async () => {
    const w = setup();
    for (const leave of [() => w.send({ type: "hide" }), () => w.sendSource()]) {
      w.sendSource();
      w.show(2 * S);
      await w.told({ path: 4, goals: 1 });
      leave();
      await w.told({ path: 0, goals: 0, paths: 0 });
      expect(w.lines()).toEqual([]);
      expect(w.markers()).toEqual([]);
    }
  });

  it("does not draw an answer that is out of date", async () => {
    const held: ((r: Response) => void)[] = [];
    const w = setup({ overlays: () => new Promise((r) => held.push(r)) });
    w.show(3 * S);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    w.show(2 * S);
    await vi.waitFor(() => expect(held).toHaveLength(2));
    expect(w.of_("/overlays")[0]?.signal?.aborted).toBe(true);
    held[0]?.(Response.json({ goals: [], paths: [] }));
    held[1]?.(Response.json(at(w.of_("/overlays")[1] as FetchCall)));
    await w.told({ tNs: 2 * S, goals: 1 });
    expect(w.statuses.filter((s) => s.tNs !== null)).toHaveLength(1);
  });

  it("finishes the step it is on while playing", async () => {
    const held: (() => void)[] = [];
    const w = setup({
      overlays: (c) => new Promise((r) => held.push(() => r(Response.json(at(c))))),
    });
    w.show(2 * S, { playing: true });
    await vi.waitFor(() => expect(held).toHaveLength(1));
    w.show(3 * S, { playing: true });
    held[0]?.();
    await w.told({ tNs: 2 * S });
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1]?.();
    await w.told({ tNs: 3 * S });
  });

  it("hides goals and planned paths of another time when the asked one takes long", async () => {
    let isHeld = false;
    const w = setup({
      overlays: (c) => (isHeld ? new Promise<Response>(() => {}) : Response.json(at(c))),
    });
    w.show(2 * S);
    await w.told({ goals: 1, paths: 1 });
    isHeld = true;
    w.show(3 * S);
    await pause();
    expect(w.planned()).toHaveLength(1);
    await pause(SCENE3D_SETTINGS.staleNoteDelayMs + 50);
    expect(w.planned()).toEqual([]);
    expect(w.markers()).toEqual([]);
    expect(w.statuses.at(-1)).toMatchObject({ goals: 0, paths: 0, tNs: null, loading: true });
    expect(w.driven()).toHaveLength(2);
  });

  it("says when the overlays or the track cannot be fetched, and tries again later", async () => {
    for (const route of ["pose", "overlays"] as const) {
      let fails = true;
      const answer: Answer = (c) =>
        fails
          ? apiErrorResponse(500, "internal")
          : route === "pose"
            ? track()
            : Response.json(at(c));
      const w = setup({ [route]: answer });
      w.show(2 * S);
      await w.told({ failed: "internal", loading: false });
      fails = false;
      w.show(3 * S);
      await w.told({ failed: null, path: 4, goals: 1, tNs: 3 * S });
    }
  });

  it("says that it works again after an unexpected error", async () => {
    const w = setup();
    w.renderer.create_markers.mockImplementationOnce(() => {
      throw new Error("odd");
    });
    w.recovered.mockClear();
    w.show(2 * S);
    await w.told({ failed: "request_failed", loading: false });
    expect(w.report).toHaveBeenCalledOnce();
    expect(w.recovered).not.toHaveBeenCalled();
    w.show(3 * S);
    await w.told({ failed: null, goals: 1, tNs: 3 * S });
    expect(w.recovered).toHaveBeenCalled();
  });

  /** Two goals and two planned paths at 2 s, the second goal and path alone at 3 s. */
  const two: Answer = (c) => {
    const all = at(c);
    const other = <T extends { entry: string }>(item: T | undefined, entry: string) => ({
      ...(item as T),
      entry,
    });
    const goals = [...all.goals, other(all.goals[0], "other_goal")];
    const paths = [...all.paths, other(all.paths[0], "other_plan")];
    const from = Number(c.query.get("t")) === 3 * S ? 1 : 0;
    return Response.json({ goals: goals.slice(from), paths: paths.slice(from) });
  };

  it("keeps the colour of a topic whatever else there is, and drops surplus goals", async () => {
    const w = setup({ overlays: two });
    const goalColors = () => w.markers()[0]?.colors;
    w.show(2 * S);
    await w.told({ goals: 2, paths: 2 });
    expect(w.planned().map((l) => l.colors)).toEqual([[RED], [GREEN]]);
    expect(goalColors()).toEqual([RED, GREEN]);
    w.show(3 * S);
    await w.told({ goals: 1, paths: 1, tNs: 3 * S });
    expect(w.planned().map((l) => l.colors)).toEqual([[GREEN]]);
    expect(goalColors()).toEqual([GREEN]);
  });

  it("does not draw what it began while playing after a pause and a seek", async () => {
    const held: (() => void)[] = [];
    const w = setup({
      overlays: (c) => new Promise((r) => held.push(() => r(Response.json(at(c))))),
    });
    w.show(2 * S, { playing: true });
    await vi.waitFor(() => expect(held).toHaveLength(1));
    w.show(4 * S);
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[0]?.();
    await pause();
    expect(w.planned()).toEqual([]);
    held[1]?.();
    await w.told({ tNs: 4 * S });
  });

  it("gives up on a track the server refuses, until there is a new source", async () => {
    const w = setup({ pose: () => apiErrorResponse(400, "invalid_request") });
    for (const s of [2, 3, 4]) {
      w.show(s * S);
      await w.told({ tNs: s * S, failed: "invalid_request", loading: false });
    }
    expect(w.of_("/pose")).toHaveLength(1);
    // the banner is about the path: it goes with it
    w.show(4 * S, { showPath: false });
    await w.told({ failed: null });
    w.show(4 * S);
    await w.told({ failed: "invalid_request" });
    expect(w.of_("/pose")).toHaveLength(1);
    w.sendSource();
    w.show(4 * S);
    await vi.waitFor(() => expect(w.of_("/pose")).toHaveLength(2));
  });

  it("draws the path in one colour when the Color field cannot colour it", async () => {
    const w = setup(
      {
        pose: (c) => (c.query.has("color") ? apiErrorResponse(400, "invalid_request") : track()),
      },
      { color: "events.text" },
    );
    w.show(2 * S);
    await w.told({ path: 4, failed: null, loading: false });
    expect(w.driven()[0]?.colors).toEqual([FLAT_COLOR]);
    expect(w.of_("/pose").map((c) => c.query.get("color"))).toEqual(["events.text", null]);
  });

  it("tries a track again, with its Color field, after a conflict that passes", async () => {
    let fails = true;
    const w = setup(
      { pose: () => (fails ? apiErrorResponse(409, "ingesting") : track()) },
      { color: "battery.level" },
    );
    w.show(2 * S);
    await w.told({ failed: "ingesting", loading: false });
    fails = false;
    w.show(3 * S);
    await w.told({ failed: null, path: 4, tNs: 3 * S });
    expect(w.of_("/pose").map((c) => c.query.get("color"))).toEqual([
      "battery.level",
      "battery.level",
    ]);
  });

  it("is loading while it tries again", async () => {
    let fails = true;
    const held: (() => void)[] = [];
    const answer: Answer = (c) =>
      fails
        ? apiErrorResponse(500, "internal")
        : new Promise((r) => held.push(() => r(Response.json(at(c)))));
    const w = setup({ overlays: answer });
    w.show(2 * S);
    await w.told({ failed: "internal", loading: false });
    fails = false;
    w.show(3 * S);
    await w.told({ failed: "internal", loading: true });
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held[0]?.();
    await w.told({ failed: null, loading: false });
  });
});
