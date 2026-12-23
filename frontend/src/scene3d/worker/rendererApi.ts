// The subset of r3v-renderer (public/r3v/r3v_renderer.js) the render worker and its modules call,
// so tests can fake it. A task that calls more of the renderer adds it here.
import type { Vec3 } from "../protocol";
import type { VoxelLayers } from "./layers";

/** Triangles of the chunks changed since the last call; taken by update_geometry_layer. */
export interface GeometryDelta {
  readonly length: number;
  /** Gives the wasm memory back; the object cannot be used afterwards. */
  free(): void;
}

export interface Tesselator {
  configure(configuration: { voxel_size: number; marching_cubes_enabled?: boolean }): void;
  /** FULL groups of 32784 bytes (docs/data-formats.md "Voxel stream"). */
  replace_input_bytes(bytes: Uint8Array): void;
  /** DELTA blocks of 16 bytes. */
  update_input_bytes(bytes: Uint8Array): void;
  get_output_geometry_delta(cameraState: undefined): GeometryDelta | undefined;
  /** As GeometryDelta.free. */
  free(): void;
}

/** Opaque: what get_state gives and present takes. */
export type CameraState = object;

export interface Camera {
  look_at(target: Vec3, distance: number, yawDeg: number, pitchDeg: number): void;
  get_state(aspectRatio: number): CameraState;
  with_clip_planes(near: number, far: number): Camera;
}

export interface Pose {
  linear: Vec3;
  /** Quaternion x, y, z, w. */
  rotational: [number, number, number, number];
}

export interface GridDescription {
  size: Vec3;
  resolution: Vec3;
  color: Vec3;
  frame: string;
  pose: Pose;
}

export interface LineDescription {
  /** In the world, Y up. */
  points: Vec3[] | Float32Array;
  /** sRGB, one for the strip or one per point. */
  colors: Vec3[];
  width_px: number;
  depth_test: boolean;
}

export interface Renderer {
  configure(configuration: { width: number; height: number; background_color?: Vec3 }): void;
  set_frame_transform(frame: string, transform: Pose): void;
  create_grid(description: GridDescription): number;
  create_line_strip(description: LineDescription): number;
  update_line_strip(id: number, description: LineDescription): void;
  remove_line_strip(id: number): void;
  /** False when the canvas had no texture to draw into. */
  present(cameraState: CameraState): boolean;
  /** Throws RangeError, changing nothing, when the chunks do not fit the GPU's largest buffer. */
  update_geometry_layer(layer: number, delta: GeometryDelta): void;
  clear_geometry_layer(layer: number): void;
  set_geometry_layer_color(layer: number, color: Vec3 | null): void;
  set_geometry_layer_visible(layer: number, visible: boolean): void;
}

/** The glue module; `default` is wasm-bindgen's init. */
export interface R3vModule {
  default(input: { module_or_path: string }): Promise<unknown>;
  WgpuRenderer: { create_for_canvas(canvas: OffscreenCanvas): Promise<Renderer> };
  CpuTesselator: new () => Tesselator;
  OrbitCamera: new (target: Vec3, distance: number, yawDeg: number, pitchDeg: number) => Camera;
}

/** What a scene module gets. */
export interface RendererApi {
  r3v: R3vModule;
  renderer: Renderer;
  /** The voxel layers; the layer.* messages change the same ones. */
  layers: VoxelLayers;
  /** Draws a frame soon; call it after a change made outside of handle(). */
  invalidate(): void;
  /** Sends the page a { type: "module" } event of this module. */
  send(payload: unknown): void;
  /**
   * Reports an error of work that goes on after handle() returned, as one thrown by handle() is: a
   * trap of the wasm module stops the scene, anything else is a note beside the picture.
   */
  report(e: unknown): void;
}

export interface SceneModule {
  /** A { type: "module" } message for this module; a frame is drawn after it. */
  handle(payload: unknown): void;
}
