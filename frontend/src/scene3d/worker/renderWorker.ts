// The render worker of the 3D view: it owns r3v-renderer (wasm) and the OffscreenCanvas. Messages
// are in ../protocol.ts. createRenderWorker holds the logic, so tests run it without a worker.
import { DEFAULT_CAMERA, MAX_DISTANCE } from "../camera";
import type { ErrorCode, Vec3, WorkerEvent, WorkerRequest } from "../protocol";
import { watchDeviceLoss } from "./deviceLoss";
import { modules as sceneModules } from "./modules";
import type { Camera, Pose, R3vModule, RendererApi, SceneModule, Tesselator } from "./rendererApi";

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
/** ROS axes (Z up) in the renderer's Y-up world: (x, y, z) is (x, z, -y). */
const ROS_TO_WORLD: Pose = {
  linear: [0, 0, 0],
  rotational: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
};
const NEAR_M = 0.1;
/** Frames in a row without a canvas texture after which the GPU device counts as lost. */
const MAX_MISSED_FRAMES = 100;

interface Scene {
  api: RendererApi;
  camera: Camera;
  canvas: OffscreenCanvas;
  width: number;
  height: number;
}

interface Layer {
  tesselator: Tesselator;
  voxelSize: number;
  chunks: number;
}

const detail = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** An error the page has a text of its own for. */
class Refused extends Error {
  constructor(
    readonly code: ErrorCode,
    text: string,
  ) {
    super(text);
  }
}

/** Returns the handler of the requests. */
export function createRenderWorker(deps: WorkerDeps): (request: WorkerRequest) => void {
  let scene: Scene | null = null;
  /** Requests that arrived while the renderer starts. */
  const queue: WorkerRequest[] = [];
  const layers = new Map<number, Layer>();
  const modules = new Map<string, SceneModule>();
  let scheduled = false;
  let failed = false;
  let missed = 0;

  /** The scene stops; only the first cause is reported. */
  const fail = (code: ErrorCode, e?: unknown) => {
    if (failed) return;
    failed = true;
    const text = e === undefined ? {} : { detail: detail(e) };
    deps.post({ type: "error", code, ...text, fatal: true });
  };

  const report = (code: ErrorCode, e: unknown, id?: number) => {
    const of = id === undefined ? {} : { id };
    deps.post({ type: "error", code, detail: detail(e), fatal: false, ...of });
  };

  const invalidate = () => {
    if (scheduled || failed) return;
    scheduled = true;
    deps.nextFrame(draw);
  };

  /** Draws a frame now; false when the canvas had no texture. */
  const present = ({ api, camera, width, height }: Scene) =>
    api.renderer.present(camera.get_state(width / height));

  function draw(): void {
    scheduled = false;
    if (!scene || failed) return;
    try {
      if (present(scene)) {
        missed = 0;
        deps.post({
          type: "frame",
          uploadedChunks: [layers.get(0)?.chunks ?? 0, layers.get(1)?.chunks ?? 0],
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
    renderer.configure({ width, height, background_color: BACKGROUND });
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
    scene = { api: { r3v, renderer, invalidate }, camera, canvas, width, height };
    deps.post({ type: "ready" });
    invalidate();
    queue.splice(0).forEach(handle);
  }

  function clearLayer(s: Scene, id: number): void {
    if (layers.delete(id)) s.api.renderer.clear_geometry_layer(id);
  }

  /** Uploads the changes of a layer; a layer that does not fit the GPU is dropped. */
  function upload(s: Scene, id: number, layer: Layer): void {
    const delta = layer.tesselator.get_output_geometry_delta(undefined);
    if (!delta) return;
    const chunks = delta.length;
    try {
      s.api.renderer.update_geometry_layer(id, delta);
      layer.chunks += chunks;
    } catch (e) {
      // the tesselator counts these chunks as delivered, so the layer starts over
      clearLayer(s, id);
      throw e instanceof RangeError ? new Refused("layer_too_large", e.message) : e;
    }
  }

  function apply(s: Scene, request: WorkerRequest): void {
    const { renderer, r3v } = s.api;
    switch (request.type) {
      case "init":
        return;
      case "resize":
        s.width = request.width;
        s.height = request.height;
        renderer.configure({
          width: s.width,
          height: s.height,
          background_color: BACKGROUND,
        });
        break;
      case "camera":
        s.camera.look_at(request.target, request.distance, request.yawDeg, request.pitchDeg);
        break;
      case "layer.replace": {
        const { layer: id, voxelSize } = request;
        // chunks of another voxel size are not replaced by key, so the layer starts over
        if (layers.get(id)?.voxelSize !== voxelSize) clearLayer(s, id);
        let layer = layers.get(id);
        if (!layer) {
          const tesselator = new r3v.CpuTesselator();
          tesselator.configure({ voxel_size: voxelSize });
          layer = { tesselator, voxelSize, chunks: 0 };
          layers.set(id, layer);
        }
        layer.chunks = 0;
        layer.tesselator.replace_input_bytes(new Uint8Array(request.full));
        renderer.set_geometry_layer_color(id, request.tint);
        renderer.set_geometry_layer_visible(id, request.visible);
        upload(s, id, layer);
        break;
      }
      case "layer.delta": {
        // without a full map there is nothing a delta could apply to
        const layer = layers.get(request.layer);
        if (!layer) return;
        layer.tesselator.update_input_bytes(new Uint8Array(request.blocks));
        upload(s, request.layer, layer);
        break;
      }
      case "layer.clear":
        clearLayer(s, request.layer);
        break;
      case "module": {
        let module = modules.get(request.name);
        if (!module) {
          const make = deps.modules[request.name];
          if (!make) throw new Refused("unknown_module", request.name);
          module = make(s.api);
          modules.set(request.name, module);
        }
        module.handle(request.payload);
        break;
      }
      case "export.png": {
        // The canvas keeps its picture only until the frame is shown: nothing may be awaited
        // between present and the convertToBlob call in readFrame.
        if (!present(s)) throw new Error("no frame to export");
        const { width, height } = s;
        deps.readFrame(s.canvas, width, height).then(
          (pixels) => {
            const rgba = pixels.buffer as ArrayBuffer;
            deps.post({ type: "exported", id: request.id, rgba, width, height }, [rgba]);
          },
          (e) => report("export_failed", e, request.id),
        );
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
        // a trap leaves the wasm module unusable
        if (e instanceof WebAssembly.RuntimeError) fail("renderer_failed", e);
        else if (request.type === "export.png") report("export_failed", e, request.id);
        else report(e instanceof Refused ? e.code : "request_failed", e);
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
