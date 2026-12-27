import { beforeEach, describe, expect, it, vi } from "vitest";
import { arrowResponse, arrowTable, f64, i64, u32 } from "../../test/arrow";
import { fakeR3v } from "../../test/fakeR3v";
import { apiErrorResponse, mockFetch, type FetchCall } from "../../test/fetchMock";
import { SCENE3D_SETTINGS } from "../config";
import type { RobotRequest, RobotStatus } from "../robot/messages";
import { rosToWorld } from "../robot/transform";
import { VoxelLayers } from "./layers";
import { robotModule } from "./robotModule";
import type { Pose } from "./rendererApi";

const S = 1e9;
const POSE = "GET /api/v1/sessions/k/scene/pose";
const JOINTS = "GET /api/v1/sessions/k/scene/joints";
const URDF = "GET /robot/rover.urdf";

const mesh = (filename: string) => ({ type: "mesh" as const, filename, scale: null });
const DESCRIPTION = {
  links: [
    { name: "base_footprint", visuals: [] },
    {
      name: "base_link",
      visuals: [
        { geometry: mesh("meshes/a.stl"), material: null },
        {
          geometry: { type: "box" as const, size: [1, 1, 1] as [number, number, number] },
          material: null,
        },
      ],
    },
    { name: "arm", visuals: [{ geometry: mesh("meshes/a.stl"), material: null }] },
  ],
  materials: [],
};

/** Poses at 1, 2 and 3 s at x = 1, 2, 3. */
const track = () =>
  arrowResponse(
    arrowTable({
      t_ns: i64([S, 2 * S, 3 * S]),
      x: f64([1, 2, 3]),
      y: f64([2, 2, 2]),
      z: f64([0, 0, 0]),
      qx: f64([0, 0, 0]),
      qy: f64([0, 0, 0]),
      qz: f64([0, 0, 0]),
      qw: f64([1, 1, 1]),
      segment: u32([0, 0, 0]),
    }),
  );

type Answer = (c: FetchCall) => Response | Promise<Response>;

function setup(
  routes: { pose?: Answer; joints?: Answer; urdf?: Answer } = {},
  joint = true,
  topics: { t1_ns?: number; holdNs?: number | null } = {},
) {
  const fake = fakeR3v();
  const statuses: RobotStatus[] = [];
  const report = vi.fn();
  const recovered = vi.fn();
  const invalidate = vi.fn();
  const setLevelHeight = vi.fn<(height: number | null) => void>();
  const { calls } = mockFetch({
    [URDF]: routes.urdf ?? (() => new Response("<robot/>")),
    "GET /robot/meshes/a.stl": () => new Response(new Uint8Array(4)),
    [POSE]: routes.pose ?? track,
    [JOINTS]:
      routes.joints ?? (() => Response.json({ t_ns: S, positions: { shoulder: 0.5, extra: 1 } })),
  });
  fake.r3v.UrdfDescription.read_str = vi.fn(() => ({ ...DESCRIPTION, free: vi.fn() }));
  const module = robotModule({
    r3v: fake.r3v,
    renderer: fake.renderer,
    layers: new VoxelLayers(fake.r3v, fake.renderer),
    setHeightColoring: vi.fn(),
    setLevelHeight,
    invalidate,
    send: (s) => statuses.push(s as RobotStatus),
    report,
    recovered,
    viewProj: () => [],
  });
  const send = (r: RobotRequest) => module.handle(r);
  const source = () =>
    send({
      type: "source",
      sessionKey: "k",
      poseEntry: "robot_pose",
      jointEntry: joint ? "joint_states" : null,
      window: { t0_ns: S, t1_ns: topics.t1_ns ?? 3 * S + 1 },
      holdNs: topics.holdNs === undefined ? S : topics.holdNs,
    });
  source();
  const show = (
    tNs: number | null,
    playing = false,
    level: { visible?: boolean; levelLink?: string | null } = {},
  ) => send({ type: "show", tNs, playing, visible: true, levelLink: null, ...level });
  /** The height of the level that was last said. */
  const level = () => setLevelHeight.mock.lastCall?.[0];
  const told = (status: Partial<RobotStatus>) =>
    vi.waitFor(() => expect(statuses.at(-1)).toMatchObject(status));
  /** The visibility each instance was last given. */
  const visible = () => {
    const last = new Map<number, boolean>();
    for (const [id, is] of fake.renderer.set_asset_visibility.mock.calls) {
      last.set(id as number, is as boolean);
    }
    return [...last.values()];
  };
  const transforms = () => {
    const last = new Map<number, Pose>();
    for (const [id, pose] of fake.renderer.set_asset_transform.mock.calls) {
      last.set(id as number, pose as Pose);
    }
    return [...last.values()];
  };
  const of_ = (end: string) => calls.filter((c) => c.path.endsWith(end));
  return {
    ...fake,
    statuses,
    report,
    recovered,
    send,
    source,
    show,
    told,
    visible,
    transforms,
    of_,
    level,
    setLevelHeight,
  };
}

const pause = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const HIDDEN = [false, false, false];
const SHOWN = [true, true, true];

beforeEach(() => void vi.restoreAllMocks());

describe("robot module", () => {
  it("uploads one asset per visual and posts transforms from the fed joints", async () => {
    const w = setup();
    w.show(2 * S);
    await w.told({ state: "shown", tNs: 2 * S, position: rosToWorld([2, 2, 0]) });
    expect(w.renderer.upload_asset).toHaveBeenCalledTimes(3);
    // a mesh of several visuals is fetched once
    expect(w.of_("a.stl")).toHaveLength(1);
    expect(w.meshes.filter((m) => m.free.mock.calls.length === 0)).toEqual([]);
    expect(w.visible()).toEqual(SHOWN);
    // the fake puts visual i of a link at x = i on the link, which is at z = 1 (base_link), 2 (arm)
    expect(w.transforms().map((t) => t.linear.map((v) => Math.round(v)))).toEqual([
      [2, 1, -2],
      [3, 1, -2],
      [2, 2, -2],
    ]);
    expect(w.of_("/joints")[0]?.query.get("t")).toBe(String(2 * S));
  });

  it("feeds joint positions by name and leaves unknown joints at zero", async () => {
    const w = setup();
    w.show(2 * S);
    await w.told({ state: "shown" });
    // every name goes to the robot, which ignores the ones it has no joint for; no other name is
    // added, so its other joints are at zero
    expect(w.robots[0]?.feed_sensor_input).toHaveBeenLastCalledWith({ shoulder: 0.5, extra: 1 });
  });

  it("is at zero joints before the first message and without a joint topic", async () => {
    const w = setup({ joints: () => Response.json(null) });
    w.show(2 * S);
    await w.told({ state: "shown" });
    expect(w.robots[0]?.feed_sensor_input).toHaveBeenLastCalledWith({});
    const none = setup({}, false);
    none.show(2 * S);
    await none.told({ state: "shown" });
    expect(none.of_("/joints")).toEqual([]);
  });

  it("is hidden before the first pose sample and after the hold", async () => {
    const w = setup();
    w.show(S / 2);
    await w.told({ state: "hidden", tNs: S / 2 });
    expect(w.visible()).toEqual(HIDDEN);
    w.show(3 * S);
    await w.told({ state: "shown", tNs: 3 * S });
    w.show(4 * S + 1000);
    // at once: nothing has to be fetched to know that there is no pose
    expect(w.visible()).toEqual(HIDDEN);
    await w.told({ state: "hidden", tNs: 4 * S + 1000 });
    w.show(3 * S);
    await w.told({ state: "shown" });
    w.show(null);
    expect(w.visible()).toEqual(HIDDEN);
    await w.told({ state: "hidden", tNs: null });
  });

  /** Poses every 0.1 s from 1 s to 100 s, x in tenths of a second; a long window is thinned. */
  const thinned: Answer = (c) => {
    const [t0, t1] = [Number(c.query.get("t0")), Number(c.query.get("t1"))];
    let tenths = Array.from({ length: 991 }, (_, i) => i + 10).filter(
      (i) => i * (S / 10) >= t0 && i * (S / 10) < t1,
    );
    if (tenths.length > 100) tenths = tenths.filter((i, n) => n % 100 === 0 || i === 1000);
    const fill = (v: number) => f64(tenths.map(() => v));
    return arrowResponse(
      arrowTable({
        t_ns: i64(tenths.map((i) => i * (S / 10))),
        x: f64(tenths),
        y: fill(0),
        z: fill(0),
        qx: fill(0),
        qy: fill(0),
        qz: fill(0),
        qw: fill(1),
        segment: u32(tenths.map(() => 0)),
      }),
    );
  };

  it("draws the pose of the playhead, not the last one of the thinned track", async () => {
    for (const holdNs of [S, null]) {
      const w = setup({ pose: thinned }, true, { t1_ns: 100 * S + 1, holdNs });
      w.show(19 * S);
      await w.told({ state: "shown", position: rosToWorld([190, 0, 0]) });
      // the thinned track, then the stretch from its last sample before the playhead
      const asked = w
        .of_("/pose")
        .map((c) => Number(c.query.get("t1")) - Number(c.query.get("t0")));
      expect(asked).toHaveLength(2);
      expect(asked[1]).toBeLessThan(9 * S);
    }
  });

  it("does not draw an answer that is out of date", async () => {
    const held: ((r: Response) => void)[] = [];
    const w = setup({ joints: () => new Promise((r) => held.push(r)) });
    w.show(3 * S);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    w.show(2 * S);
    await vi.waitFor(() => expect(held).toHaveLength(2));
    expect(w.of_("/joints")[0]?.signal?.aborted).toBe(true);
    held[0]?.(Response.json(null));
    held[1]?.(Response.json(null));
    await w.told({ state: "shown", tNs: 2 * S });
    expect(w.statuses.filter((s) => s.state === "shown")).toHaveLength(1);
  });

  it("finishes the step it is on while playing", async () => {
    const held: ((r: Response) => void)[] = [];
    const w = setup({ joints: () => new Promise((r) => held.push(r)) });
    w.show(2 * S, true);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    w.show(3 * S, true);
    held[0]?.(Response.json(null));
    await w.told({ state: "shown", tNs: 2 * S });
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1]?.(Response.json(null));
    await w.told({ state: "shown", tNs: 3 * S });
  });

  it("does not draw what it began while playing after a pause and a seek", async () => {
    const held: ((r: Response) => void)[] = [];
    const w = setup({ joints: () => new Promise((r) => held.push(r)) });
    w.show(2 * S, true);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    w.show(3 * S);
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[0]?.(Response.json(null));
    held[1]?.(Response.json(null));
    await w.told({ state: "shown", tNs: 3 * S });
    expect(w.statuses.filter((s) => s.state === "shown")).toHaveLength(1);
  });

  it("hides the robot of another time when the asked one takes long", async () => {
    let isHeld = false;
    const w = setup({
      joints: () => (isHeld ? new Promise<Response>(() => {}) : Response.json(null)),
    });
    w.show(2 * S);
    await w.told({ state: "shown" });
    isHeld = true;
    w.show(3 * S);
    await pause();
    expect(w.visible()).toEqual(SHOWN);
    await pause(SCENE3D_SETTINGS.staleNoteDelayMs + 50);
    expect(w.visible()).toEqual(HIDDEN);
    expect(w.statuses.at(-1)).toEqual({ state: "loading" });
  });

  it("keeps a robot that lags while playing but is drawn again and again", async () => {
    const held: ((r: Response) => void)[] = [];
    const w = setup({ joints: () => new Promise((r) => held.push(r)) }, true, {
      t1_ns: 100 * S,
      holdNs: null,
    });
    w.show(2 * S, true);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    // the playhead runs away: every answer is more than playbackLagS behind
    for (let i = 0; i < 4; i++) {
      w.show((10 + 5 * i) * S, true);
      held[i]?.(Response.json(null));
      await vi.waitFor(() => expect(held).toHaveLength(i + 2));
      await pause(SCENE3D_SETTINGS.staleNoteDelayMs / 2);
    }
    expect(w.visible()).toEqual(SHOWN);
    expect(w.statuses.every((s) => s.state === "shown")).toBe(true);
  });

  it("hides the robot and says so when a request fails, and tries again later", async () => {
    let fails = false;
    const w = setup({
      joints: () => (fails ? apiErrorResponse(500, "internal") : Response.json(null)),
    });
    w.show(2 * S);
    await w.told({ state: "shown" });
    fails = true;
    w.show(3 * S);
    await w.told({ state: "failed", code: "internal" });
    expect(w.visible()).toEqual(HIDDEN);
    fails = false;
    w.show(2 * S);
    await w.told({ state: "shown", tNs: 2 * S });
  });

  it("gives up on a model that cannot be loaded, and reports it once", async () => {
    const w = setup({ urdf: () => new Response("", { status: 404 }) });
    w.show(2 * S);
    await w.told({ state: "failed", code: "robot_model" });
    w.show(3 * S);
    await pause();
    w.source();
    w.show(2 * S);
    await w.told({ state: "failed", code: "robot_model" });
    expect(w.of_(".urdf")).toHaveLength(1);
    expect(w.report).toHaveBeenCalledTimes(1);
    expect(w.renderer.upload_asset).not.toHaveBeenCalled();
  });

  it("loads the model again after a failure that may pass", async () => {
    for (const failure of [
      () => new Response("", { status: 503 }),
      () => Promise.reject(new TypeError("offline")),
    ]) {
      let fails = true;
      const w = setup({ urdf: () => (fails ? failure() : new Response("<robot/>")) });
      w.show(2 * S);
      await w.told({ state: "failed", code: "robot_model" });
      expect(w.recovered).not.toHaveBeenCalled();
      fails = false;
      w.show(3 * S);
      await w.told({ state: "shown" });
      expect(w.recovered).toHaveBeenCalled();
    }
  });

  it("removes what it uploaded when a part does not fit", async () => {
    const w = setup();
    w.renderer.upload_asset
      .mockImplementationOnce(() => [7])
      .mockImplementationOnce(() => {
        throw new RangeError("too large");
      });
    w.show(2 * S);
    await w.told({ state: "failed" });
    expect(w.renderer.remove_asset).toHaveBeenCalledWith(7);
    expect(w.report).toHaveBeenCalledTimes(1);
  });

  it("removes the robot assets when the view closes", async () => {
    const w = setup();
    w.show(2 * S);
    await w.told({ state: "shown" });
    const ids = () => w.renderer.upload_asset.mock.results.map((r) => (r.value as number[])[0]);
    w.send({ type: "hide" });
    expect(w.renderer.remove_asset.mock.calls.map((c) => (c as unknown[])[0])).toEqual(ids());
    // opened again, the model is uploaded again
    w.source();
    w.show(3 * S);
    await w.told({ state: "shown", tNs: 3 * S });
    expect(w.renderer.upload_asset).toHaveBeenCalledTimes(6);
    expect(w.renderer.remove_asset).toHaveBeenCalledTimes(3);
  });

  it("removes the robot assets of a replaced source", async () => {
    const w = setup();
    w.show(2 * S);
    await w.told({ state: "shown" });
    w.source();
    expect(w.renderer.remove_asset).toHaveBeenCalledTimes(3);
    w.show(3 * S);
    await w.told({ state: "shown", tNs: 3 * S });
    expect(w.renderer.upload_asset).toHaveBeenCalledTimes(6);
  });

  it("uploads nothing of a model that arrives after the view closed", async () => {
    let answer = () => {};
    const w = setup({
      urdf: () => new Promise((r) => (answer = () => r(new Response("<robot/>")))),
    });
    w.show(2 * S);
    await pause();
    w.send({ type: "hide" });
    answer();
    await pause();
    expect(w.renderer.upload_asset).not.toHaveBeenCalled();
    expect(w.report).not.toHaveBeenCalled();
  });
});

describe("robot module, level of the map colors", () => {
  /** Poses at 1 s, 2 m up, rolled by 90 degrees: the y axis of the rover points up. */
  const rolled = () =>
    arrowResponse(
      arrowTable({
        t_ns: i64([S]),
        x: f64([1]),
        y: f64([2]),
        z: f64([2]),
        qx: f64([Math.SQRT1_2]),
        qy: f64([0]),
        qz: f64([0]),
        qw: f64([Math.SQRT1_2]),
        segment: u32([0]),
      }),
    );

  it("is the height of the link in the world", async () => {
    const w = setup();
    w.show(S, false, { levelLink: "arm" });
    await w.told({ state: "shown" });
    // link 2 lies at x 2, z 2 on the rover, which is level at height 0
    expect(w.level()).toBeCloseTo(2);
  });

  it("takes the height and not the tilt of the link", async () => {
    const w = setup({ pose: rolled });
    w.show(S, false, { levelLink: "arm" });
    await w.told({ state: "shown" });
    // rolled, the z of the link points sideways: it is as high as the rover
    expect(w.level()).toBeCloseTo(2);
  });

  it("is the height of the rover for a link the model does not have", async () => {
    const w = setup({ pose: rolled });
    w.show(S, false, { levelLink: "no_such_link" });
    await w.told({ state: "shown" });
    expect(w.level()).toBeCloseTo(2);
  });

  it("is followed with the model hidden, which stays hidden", async () => {
    const w = setup();
    w.show(S, false, { visible: false, levelLink: "arm" });
    await w.told({ state: "shown" });
    expect(w.visible()).toEqual(HIDDEN);
    expect(w.level()).toBeCloseTo(2);
  });

  it("is none when the level does not follow the rover", async () => {
    const w = setup();
    w.show(S);
    await w.told({ state: "shown" });
    expect(w.level()).toBeNull();
  });

  it("is none before the first pose, without a playhead and after the view closed", async () => {
    for (const leave of [
      (w: ReturnType<typeof setup>) => w.show(S / 2, false, { levelLink: "arm" }),
      (w: ReturnType<typeof setup>) => w.show(null, false, { levelLink: "arm" }),
      (w: ReturnType<typeof setup>) => w.send({ type: "hide" }),
    ]) {
      const w = setup();
      w.show(S, false, { levelLink: "arm" });
      await w.told({ state: "shown" });
      leave(w);
      await vi.waitFor(() => expect(w.level()).toBeNull());
    }
  });

  it("stays while the pose of a new time cannot be fetched", async () => {
    let calls = 0;
    const w = setup({
      joints: () =>
        ++calls > 1 ? apiErrorResponse(500, "internal") : Response.json({ t_ns: S, positions: {} }),
    });
    w.show(S, false, { levelLink: "arm" });
    await w.told({ state: "shown" });
    w.show(2 * S, false, { levelLink: "arm" });
    await w.told({ state: "failed" });
    expect(w.level()).toBeCloseTo(2);
  });

  it("changes the link and the visibility without another upload or a level of the map", async () => {
    const w = setup();
    w.show(S, false, { levelLink: "arm" });
    await w.told({ state: "shown" });
    const uploads = w.renderer.upload_asset.mock.calls.length;
    w.setLevelHeight.mockClear();
    w.show(S, false, { visible: false, levelLink: "base_link" });
    // at once, without waiting for the pose
    expect(w.visible()).toEqual(HIDDEN);
    await vi.waitFor(() => expect(w.setLevelHeight).toHaveBeenCalled());
    expect(w.setLevelHeight).not.toHaveBeenCalledWith(null);
    expect(w.renderer.upload_asset.mock.calls).toHaveLength(uploads);
    expect(w.renderer.remove_asset).not.toHaveBeenCalled();
  });

  it("draws with the settings asked for last, also for work that was on its way", async () => {
    let answer: (r: Response) => void = () => {};
    const w = setup({ joints: () => new Promise<Response>((done) => (answer = done)) });
    w.show(S, false, { levelLink: "arm" });
    await vi.waitFor(() => expect(w.of_("joints")).toHaveLength(1));
    w.show(S, false, { visible: false });
    answer(Response.json({ t_ns: S, positions: {} }));
    await w.told({ state: "shown" });
    expect(w.renderer.set_asset_visibility.mock.calls.filter(([, is]) => is === true)).toEqual([]);
    expect(w.setLevelHeight).not.toHaveBeenCalledWith(expect.any(Number));
  });

  it("is none with a model that cannot be loaded", async () => {
    const w = setup({ urdf: () => apiErrorResponse(404, "not_found") });
    w.show(S, false, { levelLink: "arm" });
    await w.told({ state: "failed" });
    expect(w.level()).toBeNull();
  });
});
