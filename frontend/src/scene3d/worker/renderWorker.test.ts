import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeR3v } from "../../test/fakeR3v";
import type { WorkerEvent, WorkerRequest } from "../protocol";
import { Refused } from "./layers";
import type { RendererApi } from "./rendererApi";
import { createRenderWorker, type WorkerDeps } from "./renderWorker";

function setup(extra: Partial<WorkerDeps> = {}) {
  const fake = fakeR3v();
  const events: WorkerEvent[] = [];
  const frames: (() => void)[] = [];
  const pixels = new Uint8ClampedArray(4 * 320 * 200);
  const load = vi.fn(() => Promise.resolve(fake.r3v));
  const send = createRenderWorker({
    post: (e) => events.push(e),
    nextFrame: (f) => frames.push(f),
    load,
    readFrame: vi.fn(() => Promise.resolve(pixels)),
    modules: {},
    watchDeviceLoss: vi.fn(),
    ...extra,
  });
  /** Runs the scheduled frames. */
  const draw = () => frames.splice(0).forEach((f) => f());
  const init: WorkerRequest = {
    type: "init",
    canvas: {} as OffscreenCanvas,
    glueUrl: "http://x/r3v/r3v_renderer.js",
    wasmUrl: "http://x/r3v/r3v_renderer_bg.wasm",
    width: 320,
    height: 200,
  };
  const start = async (...before: WorkerRequest[]) => {
    send(init);
    before.forEach(send);
    await vi.waitFor(() => expect(events).toContainEqual({ type: "ready" }));
  };
  return { ...fake, events, send, draw, start, load, frames };
}

const replace = (layer: number, voxelSize = 0.1): WorkerRequest => ({
  type: "layer.replace",
  layer,
  full: new ArrayBuffer(32),
  voxelSize,
  tint: null,
  visible: true,
});

describe("colouring of the map", () => {
  /** A started worker with a module that hands out its api. */
  async function level() {
    let api: RendererApi | undefined;
    const w = setup({
      modules: {
        level: (a) => {
          api = a;
          return { handle: () => {} };
        },
      },
    });
    await w.start({ type: "module", name: "level", payload: null });
    const last = () => w.renderer.configure.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    return { ...w, api: api as RendererApi, last };
  }
  const rover: WorkerRequest = { type: "coloring", followsRover: true, offsetM: 0.5, speed: 2 };

  it("starts with level 0 of the map and the speed of before", async () => {
    const w = await level();
    expect(w.last()).toMatchObject({
      color_depth_range: 50,
      terrain_coloring: {
        height_coloring_enabled: true,
        relative_to_robot: false,
        height_offset: 0,
        height_gain: 0.35,
      },
    });
  });

  it("colours from the level of the rover, shifted and faster", async () => {
    const w = await level();
    w.send(rover);
    w.api.setLevelHeight(1.2);
    expect(w.last()).toMatchObject({
      color_depth_range: 25,
      terrain_coloring: {
        height_coloring_enabled: true,
        relative_to_robot: true,
        robot_height: 1.2,
        height_offset: 0.5,
        height_gain: 0.7,
      },
    });
  });

  it("uses the level of the map without a height of the rover or when not following it", async () => {
    const w = await level();
    w.send(rover);
    w.api.setLevelHeight(1.2);
    w.api.setLevelHeight(null);
    expect(w.last()).toMatchObject({ terrain_coloring: { relative_to_robot: false } });
    w.api.setLevelHeight(1.2);
    w.send({ ...rover, followsRover: false });
    expect(w.last()).toMatchObject({
      terrain_coloring: { relative_to_robot: false, height_offset: 0.5 },
    });
  });

  it("keeps it all over a resize", async () => {
    const w = await level();
    w.send(rover);
    w.api.setLevelHeight(1.2);
    w.send({ type: "resize", width: 100, height: 50 });
    expect(w.last()).toMatchObject({
      width: 100,
      color_depth_range: 25,
      terrain_coloring: { relative_to_robot: true, robot_height: 1.2, height_offset: 0.5 },
    });
  });

  it("configures nothing for the same height", async () => {
    const w = await level();
    w.send(rover);
    w.api.setLevelHeight(1.2);
    w.renderer.configure.mockClear();
    w.api.setLevelHeight(1.2);
    expect(w.renderer.configure).not.toHaveBeenCalled();
    // fast colours show a few millimetres
    w.api.setLevelHeight(1.205);
    expect(w.renderer.configure).toHaveBeenCalledOnce();
  });

  it("keeps it all in an export of another size", async () => {
    const w = await level();
    w.send(rover);
    w.api.setLevelHeight(1.2);
    w.renderer.configure.mockClear();
    w.send({ type: "export.png", id: 1, width: 640, height: 400 });
    expect(w.renderer.configure.mock.calls.length).toBeGreaterThan(0);
    for (const [configuration] of w.renderer.configure.mock.calls) {
      expect(configuration).toMatchObject({
        color_depth_range: 25,
        terrain_coloring: { relative_to_robot: true, robot_height: 1.2, height_offset: 0.5 },
      });
    }
  });
});

describe("render worker", () => {
  afterEach(() => vi.restoreAllMocks());

  /** A renderer whose frames finish when the test says so. */
  function slowGpu() {
    const w = setup();
    // the clock stands still unless a test moves it
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    const unfinished: { done: () => void; fail: () => void }[] = [];
    w.renderer.frame_done.mockImplementation(
      () =>
        new Promise<void>((done, reject) =>
          unfinished.push({ done, fail: () => reject(new Error("lost")) }),
        ),
    );
    const move: WorkerRequest = {
      type: "camera",
      target: [1, 2, 3],
      distance: 7,
      yawDeg: 10,
      pitchDeg: 20,
    };
    /** Asks for two frames and leaves both unfinished. */
    const fill = async () => {
      await w.start();
      w.draw();
      w.send(move);
      w.draw();
      expect(w.renderer.present).toHaveBeenCalledTimes(2);
      w.renderer.present.mockClear();
    };
    const settled = () => new Promise((r) => setTimeout(r));
    return { ...w, now, unfinished, move, fill, settled };
  }

  it("presents no new frame while two are unfinished and draws when one finishes", async () => {
    const w = slowGpu();
    await w.fill();
    w.send(w.move);
    w.draw();
    w.send(w.move);
    w.draw();
    expect(w.renderer.present).not.toHaveBeenCalled();
    w.unfinished[0]?.done();
    await w.settled();
    w.draw();
    expect(w.renderer.present).toHaveBeenCalledOnce();
    // nothing is held back any more: a finished frame asks for no other one
    w.unfinished[1]?.done();
    w.unfinished[2]?.done();
    await w.settled();
    expect(w.frames).toHaveLength(0);
  });

  it("presents anyway when the notice of a finished frame is overdue", async () => {
    const w = slowGpu();
    await w.fill();
    w.send(w.move);
    w.draw();
    w.now.mockReturnValue(1249);
    w.draw();
    expect(w.renderer.present).not.toHaveBeenCalled();
    w.now.mockReturnValue(1250);
    w.draw();
    expect(w.renderer.present).toHaveBeenCalledOnce();
  });

  it("draws the latest camera and size once a held frame can go", async () => {
    const w = slowGpu();
    await w.fill();
    w.send(w.move);
    w.draw();
    w.send({ ...w.move, distance: 9 });
    w.send({ type: "resize", width: 640, height: 200 });
    w.draw();
    w.unfinished[0]?.done();
    await w.settled();
    w.draw();
    expect(w.cameras[0]?.look_at).toHaveBeenLastCalledWith([1, 2, 3], 9, 10, 20);
    expect(w.renderer.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 640, height: 200 }),
    );
    expect(w.renderer.present).toHaveBeenCalledOnce();
    expect(w.renderer.present).toHaveBeenCalledWith({ aspect: 3.2 });
  });

  it("goes on drawing when waiting for a frame fails", async () => {
    const w = slowGpu();
    await w.fill();
    w.send(w.move);
    w.draw();
    w.unfinished[0]?.fail();
    await w.settled();
    w.draw();
    expect(w.renderer.present).toHaveBeenCalledOnce();
  });

  it("exports a picture while frames are unfinished", async () => {
    const w = slowGpu();
    await w.fill();
    w.send({ type: "export.png", id: 7, width: 320, height: 200 });
    await w.settled();
    expect(w.renderer.present).toHaveBeenCalledOnce();
    expect(w.events).toContainEqual(expect.objectContaining({ type: "exported", id: 7 }));
  });

  it("draws the view again right after an export of another size, also at the limit", async () => {
    const w = slowGpu();
    await w.fill();
    w.send({ type: "export.png", id: 7, width: 640, height: 400 });
    w.renderer.present.mockClear();
    w.draw();
    expect(w.renderer.present).toHaveBeenCalledOnce();
  });

  it("loads the glue, draws the grid and reports ready and a frame", async () => {
    const w = setup();
    await w.start();
    expect(w.load).toHaveBeenCalledWith(
      "http://x/r3v/r3v_renderer.js",
      "http://x/r3v/r3v_renderer_bg.wasm",
    );
    expect(w.renderer.configure).toHaveBeenCalledWith(
      expect.objectContaining({ width: 320, height: 200 }),
    );
    expect(w.renderer.create_grid).toHaveBeenCalledOnce();
    w.draw();
    expect(w.renderer.present).toHaveBeenCalledWith({ aspect: 1.6 });
    expect(w.events).toContainEqual({ type: "frame", uploadedChunks: [0, 0] });
  });

  it("marks the map X axis red and the Y axis green", async () => {
    const w = setup();
    await w.start();
    // map (x, y, z) is the world's (x, z, -y)
    expect(w.renderer.create_line_strip.mock.calls).toEqual([
      [
        expect.objectContaining({
          points: [
            [0, 0, 0],
            [1, 0, 0],
          ],
          colors: [[0.85, 0.3, 0.25]],
        }),
      ],
      [
        expect.objectContaining({
          points: [
            [0, 0, 0],
            [0, 0, -1],
          ],
          colors: [[0.3, 0.75, 0.35]],
        }),
      ],
    ]);
  });

  it("handles messages sent while it starts, after ready", async () => {
    const w = setup();
    await w.start({ type: "resize", width: 100, height: 50 });
    expect(w.renderer.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 100, height: 50 }),
    );
  });

  it("colors by height until told otherwise, also after a resize", async () => {
    let api: RendererApi | undefined;
    const w = setup({ modules: { m: (a) => ((api = a), { handle: () => {} }) } });
    const by = (on: boolean) => ({
      terrain_coloring: expect.objectContaining({ height_coloring_enabled: on }) as unknown,
    });
    const height = by(true);
    const distance = by(false);
    await w.start({ type: "module", name: "m", payload: null });
    expect(w.renderer.configure).toHaveBeenLastCalledWith(expect.objectContaining(height));
    api?.setHeightColoring(false);
    expect(w.renderer.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...distance, width: 320, height: 200 }),
    );
    w.send({ type: "resize", width: 100, height: 50 });
    expect(w.renderer.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...distance, width: 100, height: 50 }),
    );
  });

  it("moves the camera", async () => {
    const w = setup();
    await w.start();
    w.send({ type: "camera", target: [1, 2, 3], distance: 7, yawDeg: 10, pitchDeg: 20 });
    expect(w.cameras[0]?.look_at).toHaveBeenLastCalledWith([1, 2, 3], 7, 10, 20);
  });

  it("replaces, updates and clears a layer with a tesselator of its own", async () => {
    const w = setup();
    await w.start();
    w.send(replace(0));
    w.send(replace(1));
    expect(w.tesselators).toHaveLength(2);
    expect(w.renderer.update_geometry_layer).toHaveBeenCalledTimes(2);
    w.send({ type: "layer.delta", layer: 0, blocks: new ArrayBuffer(16) });
    expect(w.tesselators[0]?.update_input_bytes).toHaveBeenCalledOnce();
    w.draw();
    expect(w.events).toContainEqual({ type: "frame", uploadedChunks: [6, 3] });
    w.send({ type: "layer.clear", layer: 0 });
    expect(w.renderer.clear_geometry_layer).toHaveBeenLastCalledWith(0);
  });

  it("never applies a delta to a layer without a full map", async () => {
    const w = setup();
    await w.start();
    w.send({ type: "layer.delta", layer: 0, blocks: new ArrayBuffer(16) });
    expect(w.tesselators).toHaveLength(0);
    expect(w.renderer.update_geometry_layer).not.toHaveBeenCalled();
  });

  it("starts a layer over when the voxel size changes", async () => {
    const w = setup();
    await w.start();
    w.send(replace(0, 0.1));
    w.send(replace(0, 0.1));
    expect(w.tesselators).toHaveLength(1);
    w.send(replace(0, 0.2));
    expect(w.tesselators).toHaveLength(2);
    expect(w.renderer.clear_geometry_layer).toHaveBeenCalledWith(0);
  });

  it("drops a layer that does not fit and goes on", async () => {
    const w = setup();
    await w.start();
    w.renderer.update_geometry_layer.mockImplementationOnce(() => {
      throw new RangeError("too large");
    });
    w.send(replace(0));
    expect(w.events).toContainEqual({
      type: "error",
      code: "layer_too_large",
      detail: "too large",
      fatal: false,
    });
    expect(w.renderer.clear_geometry_layer).toHaveBeenCalledWith(0);
    w.send({ type: "layer.delta", layer: 0, blocks: new ArrayBuffer(16) });
    expect(w.tesselators[0]?.update_input_bytes).not.toHaveBeenCalled();
  });

  it("routes module payloads to one instance per module", async () => {
    const handle = vi.fn();
    const make = vi.fn(() => ({ handle }));
    const w = setup({ modules: { robot: make } });
    await w.start();
    w.send({ type: "module", name: "robot", payload: 1 });
    w.send({ type: "module", name: "robot", payload: 2 });
    expect(make).toHaveBeenCalledOnce();
    expect(handle.mock.calls).toEqual([[1], [2]]);
    w.send({ type: "module", name: "nope", payload: 0 });
    expect(w.events.at(-1)).toMatchObject({ code: "unknown_module", fatal: false });
  });

  it("gives a module the layers and passes its events on under its name", async () => {
    const make = (api: RendererApi) => ({
      handle: () => {
        api.layers.replace(1, new ArrayBuffer(32), 0.1, null);
        api.send({ hello: 1 });
      },
    });
    const w = setup({ modules: { voxels: make } });
    await w.start();
    w.send({ type: "module", name: "voxels", payload: null });
    expect(w.events).toContainEqual({ type: "module", name: "voxels", payload: { hello: 1 } });
    w.draw();
    expect(w.events.at(-1)).toEqual({ type: "frame", uploadedChunks: [0, 3] });
  });

  it("gives a module the view projection of the camera for the canvas", async () => {
    let api: RendererApi | null = null;
    const make = (a: RendererApi) => ((api = a), { handle: () => {} });
    const w = setup({ modules: { voxels: make } });
    await w.start();
    w.cameras[0]?.get_state.mockImplementation((aspect) => ({ view_proj: [[aspect]] }));
    w.send({ type: "module", name: "voxels", payload: null });
    expect(api!.viewProj()).toEqual([[1.6]]);
  });

  it("reports what fails in a module after its handle returned", async () => {
    let api: RendererApi | null = null;
    const make = (a: RendererApi) => {
      api = a;
      return { handle: () => {} };
    };
    const w = setup({ modules: { voxels: make } });
    await w.start();
    w.send({ type: "module", name: "voxels", payload: null });
    const report = (e: unknown) => (api as RendererApi | null)?.report(e);
    report(new Refused("layer_too_large", "too big"));
    expect(w.events.at(-1)).toMatchObject({ code: "layer_too_large", fatal: false });
    report(new Error("odd"));
    expect(w.events.at(-1)).toMatchObject({ code: "request_failed", detail: "odd", fatal: false });
    report(new WebAssembly.RuntimeError("unreachable"));
    expect(w.events.at(-1)).toMatchObject({ code: "renderer_failed", fatal: true });
  });

  it("says once that a module works again after a failed request, not after another error", async () => {
    let api!: RendererApi;
    const handle = vi.fn();
    const make = (a: RendererApi) => ((api = a), { handle });
    const w = setup({ modules: { voxels: make, robot: () => ({ handle: () => {} }) } });
    await w.start();
    w.send({ type: "module", name: "voxels", payload: null });
    const recoveries = () => w.events.filter((e) => e.type === "recovered");
    api.recovered();
    api.report(new Refused("layer_too_large", "too big"));
    expect(w.events.at(-1)).toMatchObject({ code: "layer_too_large", module: "voxels" });
    api.recovered();
    expect(recoveries()).toEqual([]);
    // reported, or thrown by its handler
    api.report(new Error("odd"));
    expect(w.events.at(-1)).toMatchObject({ code: "request_failed", module: "voxels" });
    api.recovered();
    api.recovered();
    expect(recoveries()).toEqual([{ type: "recovered", module: "voxels" }]);
    handle.mockImplementationOnce(() => {
      throw new Error("odd");
    });
    w.send({ type: "module", name: "voxels", payload: null });
    api.recovered();
    expect(recoveries()).toHaveLength(2);
  });

  it("gives the memory of a dropped layer and of a delta that did not fit back", async () => {
    const w = setup();
    await w.start();
    w.send(replace(0, 0.1));
    w.send(replace(0, 0.2));
    expect(w.tesselators[0]?.free).toHaveBeenCalledOnce();
    expect(w.tesselators[1]?.free).not.toHaveBeenCalled();
    const free = vi.fn();
    w.tesselators[1]?.get_output_geometry_delta.mockReturnValueOnce({ length: 1, free });
    w.renderer.update_geometry_layer.mockImplementationOnce(() => {
      throw new RangeError("too large");
    });
    w.send(replace(0, 0.2));
    expect(free).toHaveBeenCalledOnce();
    expect(w.tesselators[1]?.free).toHaveBeenCalledOnce();
  });

  it("answers export.png with the pixels of a fresh frame", async () => {
    const readFrame = vi.fn(() => Promise.resolve(new Uint8ClampedArray(4)));
    const w = setup({ readFrame });
    await w.start();
    w.renderer.present.mockClear();
    w.send({ type: "export.png", id: 7, width: 320, height: 200 });
    // the canvas is read in the same task as the frame is drawn
    expect(w.renderer.present).toHaveBeenCalledOnce();
    expect(readFrame).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(w.events.at(-1)).toMatchObject({ type: "exported", id: 7, width: 320, height: 200 }),
    );
  });

  it("exports at the size asked for and goes back to the size of the canvas", async () => {
    const readFrame = vi.fn(() => Promise.resolve(new Uint8ClampedArray(4)));
    const w = setup({ readFrame });
    await w.start();
    w.draw();
    w.renderer.configure.mockClear();
    w.renderer.present.mockClear();
    w.send({ type: "export.png", id: 7, width: 640, height: 400 });
    expect(w.renderer.configure.mock.calls.map(([c]) => [c.width, c.height])).toEqual([
      [640, 400],
      [320, 200],
    ]);
    const [large, small] = w.renderer.configure.mock.invocationCallOrder;
    const [presented] = w.renderer.present.mock.invocationCallOrder;
    expect(large).toBeLessThan(presented ?? 0);
    expect(presented).toBeLessThan(small ?? 0);
    expect(readFrame).toHaveBeenCalledWith(expect.anything(), 640, 400);
    await vi.waitFor(() =>
      expect(w.events.at(-1)).toMatchObject({ type: "exported", id: 7, width: 640, height: 400 }),
    );
    // the canvas was cleared by the resize: it is drawn again
    w.renderer.present.mockClear();
    w.draw();
    expect(w.renderer.present).toHaveBeenCalledOnce();
  });

  it("goes back to the size of the canvas when the export cannot be drawn", async () => {
    const w = setup();
    await w.start();
    w.renderer.configure.mockClear();
    w.renderer.present.mockReturnValueOnce(false);
    w.send({ type: "export.png", id: 7, width: 640, height: 400 });
    expect(w.renderer.configure.mock.calls.map(([c]) => c.width)).toEqual([640, 320]);
    expect(w.events.at(-1)).toMatchObject({ type: "error", code: "export_failed", id: 7 });
  });

  it("keeps a crash of the renderer during an export fatal", async () => {
    const w = setup();
    await w.start();
    w.renderer.present.mockImplementationOnce(() => {
      // a renderer that trapped refuses every later call
      w.renderer.configure.mockImplementation(() => {
        throw new Error("renderer is gone");
      });
      throw new WebAssembly.RuntimeError("unreachable");
    });
    w.send({ type: "export.png", id: 7, width: 640, height: 400 });
    expect(w.events.at(-1)).toMatchObject({ type: "error", code: "renderer_failed", fatal: true });
  });

  it("reports a picture that cannot be read without stopping", async () => {
    const w = setup({ readFrame: () => Promise.reject(new Error("no picture")) });
    await w.start();
    w.send({ type: "export.png", id: 1, width: 320, height: 200 });
    await vi.waitFor(() =>
      expect(w.events.at(-1)).toEqual({
        type: "error",
        code: "export_failed",
        detail: "no picture",
        fatal: false,
        id: 1,
      }),
    );
  });

  it("is fatal when the wasm traps, and stops drawing", async () => {
    const w = setup();
    await w.start();
    w.renderer.present.mockImplementation(() => {
      throw new WebAssembly.RuntimeError("unreachable");
    });
    w.draw();
    expect(w.events).toContainEqual({
      type: "error",
      code: "renderer_failed",
      detail: "unreachable",
      fatal: true,
    });
    w.renderer.present.mockClear();
    w.send({ type: "resize", width: 10, height: 10 });
    w.draw();
    expect(w.renderer.present).not.toHaveBeenCalled();
  });

  it("is fatal when no frame can be drawn any more (lost device)", async () => {
    const w = setup();
    await w.start();
    w.renderer.present.mockReturnValue(false);
    for (let i = 0; i < 200 && w.frames.length > 0; i++) w.draw();
    expect(w.events.at(-1)).toMatchObject({ code: "device_lost", fatal: true });
    expect(w.frames).toHaveLength(0);
  });

  it("is fatal as soon as the device is lost, also while nothing is drawn", async () => {
    const order: string[] = [];
    let lose = () => {};
    const w = setup({
      watchDeviceLoss: (onLost) => {
        order.push("watch");
        lose = onLost;
      },
    });
    w.r3v.WgpuRenderer.create_for_canvas = vi.fn(() => {
      order.push("create");
      return Promise.resolve(w.renderer as never);
    });
    await w.start();
    // the device is asked for while the renderer is made, so the watch comes first
    expect(order).toEqual(["watch", "create"]);
    w.draw();
    lose();
    lose();
    expect(w.events.filter((e) => e.type === "error")).toEqual([
      expect.objectContaining({ code: "device_lost", fatal: true }),
    ]);
  });

  it("is fatal when the renderer cannot start", async () => {
    const w = setup({ load: () => Promise.reject(new Error("no adapter")) });
    w.send({
      type: "init",
      canvas: {} as OffscreenCanvas,
      glueUrl: "g",
      wasmUrl: "w",
      width: 1,
      height: 1,
    });
    await vi.waitFor(() =>
      expect(w.events).toContainEqual({
        type: "error",
        code: "init_failed",
        detail: "no adapter",
        fatal: true,
      }),
    );
  });
});
