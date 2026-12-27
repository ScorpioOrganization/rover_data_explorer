// The render worker of the 3D view: it owns r3v-renderer (wasm) and the OffscreenCanvas. Messages
// are in ../protocol.ts. createRenderWorker holds the logic, so tests run it without a worker.
import { DEFAULT_CAMERA, MAX_DISTANCE } from "../camera";
import { SCENE3D_SETTINGS } from "../config";
import { ROS_TO_WORLD } from "../robot/transform";
import type { ErrorCode, Vec3, WorkerEvent, WorkerRequest } from "../protocol";
import { watchDeviceLoss } from "./deviceLoss";
import { Refused, VoxelLayers } from "./layers";
import { modules as sceneModules } from "./modules";
import type { Camera, R3vModule, Renderer, RendererApi, SceneModule } from "./rendererApi";

export interface WorkerDeps {
  post(event: WorkerEvent, transfer?: Transferable[]): void;
  nextFrame(draw: () => void): void;
  load(glueUrl: string, wasmUrl: string): Promise<R3vModule>;
  /** RGBA pixels of what was just presented; takes the picture before it returns. */
  readFrame(canvas: OffscreenCanvas, width: number, height: number): Promise<Uint8ClampedArray>;
  modules: Record<string, (api: RendererApi) => SceneModule>;
  /** Calls `onLost` when a device asked for from now on is lost. */
  watchDeviceLoss(onLost: () => void): void;
}

/** Background of the scene, sRGB. */
const BACKGROUND: Vec3 = [0.07, 0.08, 0.1];
/** The ground grid: 40 m by 40 m around the map origin, 1 m cells. */
const GRID_SIZE_M = 40;
const GRID_COLOR: Vec3 = [0.35, 0.37, 0.4];
/** One meter along the map's X (red) and Y (green) from its origin, in world coordinates. */
const AXES: { end: Vec3; color: Vec3 }[] = [
  { end: [1, 0, 0], color: [0.85, 0.3, 0.25] },
  { end: [0, 0, -1], color: [0.3, 0.75, 0.35] },
];
const AXIS_WIDTH_PX = 3;
const NEAR_M = 0.1;
/** Frames in a row without a canvas texture after which the GPU device counts as lost. */
const MAX_MISSED_FRAMES = 100;
/** The renderer's own values of the colors by height and by distance, at speed 1. */
const HEIGHT_GAIN = 0.35;
const DEPTH_RANGE_M = 50;
/** A change of the rover's height below this is not worth a configuration. */
const LEVEL_STEP_M = 0.01;

interface Scene {
  r3v: R3vModule;
  renderer: Renderer;
  layers: VoxelLayers;
  camera: Camera;
  canvas: OffscreenCanvas;
  width: number;
  height: number;
  /** Untinted voxels by height, else by distance. */
  byHeight: boolean;
  /** Level 0 of the colors by height follows the rover, at levelHeight. */
  followsRover: boolean;
  levelHeight: number | null;
  offsetM: number;
  speed: number;
}

/** The whole configuration: what is left out goes back to the renderer's default. */
function configure({
  renderer,
  width,
  height,
  byHeight,
  followsRover,
  levelHeight,
  offsetM,
  speed,
}: Omit<Scene, "r3v" | "layers" | "camera" | "canvas">) {
  renderer.configure({
    width,
    height,
    background_color: BACKGROUND,
    color_depth_range: DEPTH_RANGE_M / speed,
    terrain_coloring: {
      height_coloring_enabled: byHeight,
      relative_to_robot: followsRover && levelHeight !== null,
      robot_height: levelHeight ?? 0,
      height_offset: offsetM,
      height_gain: HEIGHT_GAIN * speed,
    },
  });
}

const detail = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Returns the handler of the requests. */
export function createRenderWorker(deps: WorkerDeps): (request: WorkerRequest) => void {
  let scene: Scene | null = null;
  /** Requests that arrived while the renderer starts. */
  const queue: WorkerRequest[] = [];
  const modules = new Map<string, SceneModule>();
  /** The modules whose last work ended in "request_failed". */
  const troubled = new Set<string>();
  let scheduled = false;
  let failed = false;
  let missed = 0;
  /** Frames presented that the GPU has not finished. */
  let unfinished = 0;
  /** performance.now() of the last presented frame. */
  let presentedAt = 0;

  /** The scene stops; only the first cause is reported. */
  const fail = (code: ErrorCode, e?: unknown) => {
    if (failed) return;
    failed = true;
    const text = e === undefined ? {} : { detail: detail(e) };
    deps.post({ type: "error", code, ...text, fatal: true });
  };

  const report = (code: ErrorCode, e: unknown, of: { id?: number; module?: string } = {}) =>
    deps.post({ type: "error", code, detail: detail(e), fatal: false, ...of });

  /** An error of a request, or of the scene module of this name. */
  const failedWork = (e: unknown, module?: string) => {
    // a trap leaves the wasm module unusable
    if (e instanceof WebAssembly.RuntimeError) {
      fail("renderer_failed", e);
      return;
    }
    const code = e instanceof Refused ? e.code : "request_failed";
    if (module !== undefined && code === "request_failed") troubled.add(module);
    report(code, e, module === undefined ? {} : { module });
  };

  const invalidate = () => {
    if (scheduled || failed) return;
    scheduled = true;
    deps.nextFrame(draw);
  };

  /** Draws a frame now; false when the canvas had no texture. */
  const present = ({ renderer, camera, width, height }: Scene) =>
    renderer.present(camera.get_state(width / height));

  /** A presented frame is finished, or waiting for it failed (a lost device). */
  const settled = () => {
    unfinished--;
  };

  function draw(): void {
    scheduled = false;
    if (!scene || failed) return;
    // a GPU slower than the requests would queue frames, and the picture would lag behind
    const { maxFramesInFlight, frameWaitMs } = SCENE3D_SETTINGS;
    if (unfinished >= maxFramesInFlight && performance.now() - presentedAt < frameWaitMs) {
      invalidate(); // look again at the next frame
      return;
    }
    try {
      if (present(scene)) {
        missed = 0;
        unfinished++;
        presentedAt = performance.now();
        scene.renderer.frame_done().then(settled, settled);
        deps.post({
          type: "frame",
          uploadedChunks: [scene.layers.chunks(0), scene.layers.chunks(1)],
        });
      } else if (++missed < MAX_MISSED_FRAMES) {
        invalidate();
      } else {
        fail("device_lost");
      }
    } catch (e) {
      fail("renderer_failed", e);
    }
  }

  async function init(request: Extract<WorkerRequest, { type: "init" }>): Promise<void> {
    const { canvas, width, height } = request;
    const r3v = await deps.load(request.glueUrl, request.wasmUrl);
    deps.watchDeviceLoss(() => fail("device_lost"));
    const renderer = await r3v.WgpuRenderer.create_for_canvas(canvas);
    const coloring = {
      byHeight: true,
      followsRover: false,
      levelHeight: null,
      offsetM: 0,
      speed: 1,
    };
    configure({ renderer, width, height, ...coloring });
    renderer.set_frame_transform("map", ROS_TO_WORLD);
    renderer.create_grid({
      size: [GRID_SIZE_M, GRID_SIZE_M, 0],
      resolution: [1, 1, 1],
      color: GRID_COLOR,
      frame: "map",
      pose: { linear: [0, 0, 0], rotational: [0, 0, 0, 1] },
    });
    for (const { end, color } of AXES) {
      renderer.create_line_strip({
        points: [[0, 0, 0], end],
        colors: [color],
        width_px: AXIS_WIDTH_PX,
        depth_test: true,
      });
    }
    const { target, distance, yawDeg, pitchDeg } = DEFAULT_CAMERA;
    const camera = new r3v.OrbitCamera(target, distance, yawDeg, pitchDeg).with_clip_planes(
      NEAR_M,
      2 * MAX_DISTANCE,
    );
    const layers = new VoxelLayers(r3v, renderer);
    scene = { r3v, renderer, layers, camera, canvas, width, height, ...coloring };
    deps.post({ type: "ready" });
    invalidate();
    queue.splice(0).forEach(handle);
  }

  /** The interface a module of this name gets. */
  const apiOf = (s: Scene, name: string): RendererApi => ({
    r3v: s.r3v,
    renderer: s.renderer,
    layers: s.layers,
    setHeightColoring: (on) => {
      if (s.byHeight === on) return;
      s.byHeight = on;
      configure(s);
      invalidate();
    },
    setLevelHeight: (height) => {
      const before = s.levelHeight;
      if (height === before) return;
      if (height !== null && before !== null && Math.abs(height - before) < LEVEL_STEP_M) return;
      s.levelHeight = height;
      if (!s.followsRover) return;
      configure(s);
      invalidate();
    },
    invalidate,
    viewProj: () => s.camera.get_state(s.width / s.height).view_proj,
    send: (payload) => deps.post({ type: "module", name, payload }),
    report: (e) => failedWork(e, name),
    recovered: () => {
      if (troubled.delete(name)) deps.post({ type: "recovered", module: name });
    },
  });

  function apply(s: Scene, request: WorkerRequest): void {
    const { layers } = s;
    switch (request.type) {
      case "init":
        return;
      case "resize":
        s.width = request.width;
        s.height = request.height;
        configure(s);
        break;
      case "coloring":
        s.followsRover = request.followsRover;
        s.offsetM = request.offsetM;
        s.speed = request.speed;
        configure(s);
        break;
      case "camera":
        s.camera.look_at(request.target, request.distance, request.yawDeg, request.pitchDeg);
        break;
      case "layer.replace": {
        const { layer, full, voxelSize, tint, visible } = request;
        layers.replace(layer, full, voxelSize, tint, visible);
        break;
      }
      case "layer.delta":
        layers.update(request.layer, new Uint8Array(request.blocks));
        break;
      case "layer.clear":
        layers.clear(request.layer);
        break;
      case "module": {
        let module = modules.get(request.name);
        if (!module) {
          const make = deps.modules[request.name];
          if (!make) throw new Refused("unknown_module", request.name);
          module = make(apiOf(s, request.name));
          modules.set(request.name, module);
        }
        module.handle(request.payload);
        break;
      }
      case "export.png": {
        // The canvas keeps its picture only until the frame is shown: nothing may be awaited
        // between present and the convertToBlob call in readFrame.
        const { width, height } = request;
        const shown = { width: s.width, height: s.height };
        const isResized = width !== shown.width || height !== shown.height;
        const resize = (size: typeof shown) => {
          Object.assign(s, size);
          configure(s);
        };
        let isTrapped = false;
        try {
          if (isResized) resize({ width, height });
          if (!present(s)) throw new Error("no frame to export");
          deps.readFrame(s.canvas, width, height).then(
            (pixels) => {
              const rgba = pixels.buffer as ArrayBuffer;
              deps.post({ type: "exported", id: request.id, rgba, width, height }, [rgba]);
            },
            (e) => report("export_failed", e, { id: request.id }),
          );
        } catch (e) {
          isTrapped = e instanceof WebAssembly.RuntimeError;
          throw e;
        } finally {
          // A resize clears the canvas: it is drawn again at its own size, without waiting for
          // unfinished frames. A renderer that trapped takes no further call, and calling it would
          // replace the error.
          if (isResized && !isTrapped) {
            resize(shown);
            presentedAt = -Infinity;
            invalidate();
          }
        }
        return;
      }
    }
    invalidate();
  }

  function handle(request: WorkerRequest): void {
    if (failed) return;
    if (request.type === "init") {
      init(request).catch((e) => fail("init_failed", e));
    } else if (!scene) {
      queue.push(request);
    } else {
      try {
        apply(scene, request);
      } catch (e) {
        const isTrap = e instanceof WebAssembly.RuntimeError;
        if (request.type === "export.png" && !isTrap)
          report("export_failed", e, { id: request.id });
        else failedWork(e, request.type === "module" ? request.name : undefined);
      }
    }
  }
  return handle;
}

// convertToBlob and not drawImage: drawImage of a WebGPU canvas gives an empty picture in headless
// Chromium. convertToBlob takes the picture when it is called, so it stays the first statement,
// with no await before it.
async function readFrame(
  canvas: OffscreenCanvas,
  width: number,
  height: number,
): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(await canvas.convertToBlob());
  const copy = new OffscreenCanvas(width, height).getContext("2d");
  if (!copy) throw new Error("no 2d canvas");
  copy.drawImage(bitmap, 0, 0);
  bitmap.close();
  return copy.getImageData(0, 0, width, height).data;
}

// Run only as a worker, not when a test imports the module.
const WorkerScope = (globalThis as { WorkerGlobalScope?: new () => object }).WorkerGlobalScope;
if (WorkerScope && self instanceof WorkerScope) {
  const scope = self as unknown as {
    postMessage(event: WorkerEvent, transfer: Transferable[]): void;
    requestAnimationFrame(callback: () => void): number;
  };
  const handle = createRenderWorker({
    post: (event, transfer = []) => scope.postMessage(event, transfer),
    nextFrame: (draw) => void scope.requestAnimationFrame(draw),
    load: async (glueUrl, wasmUrl) => {
      // by its full URL: for a root path the Vite dev server appends ?import and refuses it
      const r3v = (await import(/* @vite-ignore */ glueUrl)) as R3vModule;
      await r3v.default({ module_or_path: wasmUrl });
      return r3v;
    },
    readFrame,
    modules: sceneModules,
    watchDeviceLoss,
  });
  self.addEventListener("message", (event) => handle((event as MessageEvent<WorkerRequest>).data));
}
