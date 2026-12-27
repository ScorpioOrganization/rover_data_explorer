// Messages between the page and the render worker (worker/renderWorker.ts). Structured clone
// friendly; ArrayBuffers are transferred.

export type Vec3 = [number, number, number];

export type WorkerRequest =
  | {
      type: "init";
      canvas: OffscreenCanvas;
      glueUrl: string;
      wasmUrl: string;
      width: number;
      height: number;
    }
  | { type: "resize"; width: number; height: number }
  | { type: "camera"; target: Vec3; distance: number; yawDeg: number; pitchDeg: number }
  | {
      type: "layer.replace";
      layer: number;
      full: ArrayBuffer;
      voxelSize: number;
      tint: Vec3 | null;
      visible: boolean;
    }
  | { type: "layer.delta"; layer: number; blocks: ArrayBuffer }
  | { type: "layer.clear"; layer: number }
  /** How the map is coloured: the level of the height colours and how fast they change. */
  | { type: "coloring"; followsRover: boolean; offsetM: number; speed: number }
  /** Extension point: robot, overlays and picking register a module by name (worker/modules.ts). */
  | { type: "module"; name: string; payload: unknown }
  | { type: "export.png"; id: number; width: number; height: number };

/** What went wrong in the worker; the page has a text for each (scene3d.error.code.*). */
export type ErrorCode =
  | "init_failed"
  | "device_lost"
  | "renderer_failed"
  | "worker_failed"
  | "layer_too_large"
  | "unknown_module"
  | "request_failed"
  | "export_failed";

export type WorkerEvent =
  | { type: "ready" }
  /**
   * detail: the text of the exception, for the console only; id: of the export that failed; module:
   * the scene module that failed.
   */
  | {
      type: "error";
      code: ErrorCode;
      fatal: boolean;
      detail?: string;
      id?: number;
      module?: string;
    }
  /** The module works again after its "request_failed". */
  | { type: "recovered"; module: string }
  /**
   * uploadedChunks: chunks uploaded to layers 0 (coarse) and 1 (detail) since their last replace;
   * a chunk that a delta uploads again counts again.
   */
  | { type: "frame"; uploadedChunks: [number, number] }
  /** What a scene module tells the page (RendererApi.send). */
  | { type: "module"; name: string; payload: unknown }
  | { type: "exported"; id: number; rgba: ArrayBuffer; width: number; height: number };
