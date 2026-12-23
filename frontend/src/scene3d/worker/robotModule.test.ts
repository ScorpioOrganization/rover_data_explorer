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

function setup(routes: { pose?: Answer; joints?: Answer; urdf?: Answer } = {}, joint = true) {
  const fake = fakeR3v();
  const statuses: RobotStatus[] = [];
  const report = vi.fn();
  const invalidate = vi.fn();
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
    invalidate,
    send: (s) => statuses.push(s as RobotStatus),
    report,
  });
  const send = (r: RobotRequest) => module.handle(r);
  const source = () =>
    send({
      type: "source",
      sessionKey: "k",
      poseEntry: "robot_pose",
      jointEntry: joint ? "joint_states" : null,
      window: { t0_ns: S, t1_ns: 3 * S + 1 },
      holdNs: S,
    });
  source();
  const show = (tNs: number | null, playing = false) => send({ type: "show", tNs, playing });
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
  return { ...fake, statuses, report, send, source, show, told, visible, transforms, of_ };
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

  it("reports a model that cannot be loaded", async () => {
    let fails = true;
    const w = setup({
      urdf: () => (fails ? new Response("", { status: 404 }) : new Response("<robot/>")),
    });
    w.show(2 * S);
    await w.told({ state: "failed" });
    expect(w.report).toHaveBeenCalledTimes(1);
    expect(w.renderer.upload_asset).not.toHaveBeenCalled();
    fails = false;
    w.show(3 * S);
    await w.told({ state: "shown" });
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

  it("hides the robot on hide, and keeps its assets for the next source", async () => {
    const w = setup();
    w.show(2 * S);
    await w.told({ state: "shown" });
    w.send({ type: "hide" });
    expect(w.visible()).toEqual(HIDDEN);
    w.source();
    w.show(3 * S);
    await w.told({ state: "shown", tNs: 3 * S });
    expect(w.renderer.upload_asset).toHaveBeenCalledTimes(3);
  });
});
