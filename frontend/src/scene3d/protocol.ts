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
  /** Extension point: robot, overlays and picking register a module by name (worker/modules.ts). */
  | { type: "module"; name: string; payload: unknown }
  | { type: "export.png"; id: number };

export type WorkerEvent =
  | { type: "ready" }
  | { type: "error"; message: string; fatal: boolean }
  /** drawnChunks: chunks uploaded to layers 0 (coarse) and 1 (detail) since their last replace. */
  | { type: "frame"; drawnChunks: [number, number] }
  | { type: "exported"; id: number; rgba: ArrayBuffer; width: number; height: number };
