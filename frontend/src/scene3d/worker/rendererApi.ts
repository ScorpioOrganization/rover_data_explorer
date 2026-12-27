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

/** What get_state gives and present takes. */
export interface CameraState {
  /** 4 x 4 by columns, with a depth of 0 to 1. */
  readonly view_proj: ArrayLike<number>[];
}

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

/** Markers of one shape, drawn in one call. */
export interface MarkersDescription {
  /** Cones and arrows point along +X before they are turned. */
  shape: "sphere" | "cube" | "cone" | "arrow";
  /** The centres, in the world, Y up. */
  positions: Vec3[];
  /** Edge, diameter or arrow length in meters, one for all or one per marker. */
  scales: number[];
  /** sRGB, one for all or one per marker. */
  colors: Vec3[];
  /** Quaternions x, y, z, w, one per marker. */
  orientations?: Pose["rotational"][];
}

export interface LineDescription {
  /** In the world, Y up. */
  points: Vec3[] | Float32Array;
  /** sRGB, one for the strip or one per point. */
  colors: Vec3[];
  width_px: number;
  depth_test: boolean;
}

/** Plain objects of UrdfDescription (the robot model). */
export interface UrdfMaterial {
  name: string | null;
  color: { rgba: number[] } | null;
}

export type UrdfGeometry =
  | { type: "mesh"; filename: string; scale: Vec3 | null }
  | { type: "box"; size: Vec3 }
  | { type: "sphere"; radius: number }
  | { type: "cylinder" | "capsule"; radius: number; length: number };

export interface UrdfDescription {
  links: {
    name: string;
    visuals: { geometry: UrdfGeometry; material: UrdfMaterial | null }[];
  }[];
  materials: UrdfMaterial[];
  free(): void;
}

export interface RobotTransforms {
  /** By link name, then visual index, relative to the root link, Z up. */
  visuals: Record<string, Pose[]>;
  /** Where the link is relative to the root link; undefined without such a link. */
  get_link_origin(link: string): number[] | undefined;
  free(): void;
}

export interface UrdfRobot {
  /** Joint positions by joint name; joints left out are at 0, unknown names are ignored. */
  feed_sensor_input(input: Record<string, number>): RobotTransforms;
}

export interface Mesh {
  free(): void;
}

export interface Renderer {
  configure(configuration: {
    width: number;
    height: number;
    background_color?: Vec3;
    /** Meters over which the colors by distance run; 50 when left out. */
    color_depth_range?: number;
    /** Left out, the voxels are colored by the distance from the camera. */
    terrain_coloring?: {
      height_coloring_enabled: boolean;
      /** Level 0 of the colors is robot_height, not height 0. */
      relative_to_robot: boolean;
      robot_height: number;
      /** Added to level 0. */
      height_offset: number;
      /** How quickly the colors reach the ends of the colormap. */
      height_gain: number;
    };
  }): void;
  set_frame_transform(frame: string, transform: Pose): void;
  create_grid(description: GridDescription): number;
  create_line_strip(description: LineDescription): number;
  update_line_strip(id: number, description: LineDescription): void;
  remove_line_strip(id: number): void;
  create_markers(description: MarkersDescription): number;
  update_markers(id: number, description: MarkersDescription): void;
  remove_markers(id: number): void;
  /** False when the canvas had no texture to draw into. */
  present(cameraState: CameraState): boolean;
  /** Resolves when the GPU has finished what was submitted before the call. */
  frame_done(): Promise<void>;
  /** Throws RangeError, changing nothing, when the chunks do not fit the GPU's largest buffer. */
  update_geometry_layer(layer: number, delta: GeometryDelta): void;
  clear_geometry_layer(layer: number): void;
  set_geometry_layer_color(layer: number, color: Vec3 | null): void;
  set_geometry_layer_visible(layer: number, visible: boolean): void;
  /** From 0 to 1 (opaque, the default); below 1 drawn after all opaque. Stays after a clear. */
  set_geometry_layer_opacity(layer: number, opacity: number): void;
  /** Instances start visible at the identity; their ids are never used again. */
  upload_asset(mesh: Mesh, instances: number): number[];
  /** Removes the whole asset of the instance. */
  remove_asset(id: number): void;
  set_asset_transform(id: number, transform: Pose): void;
  set_asset_visibility(id: number, visible: boolean): void;
  /** Linear RGB, unlike the other colours of the renderer. */
  set_asset_color(id: number, color: Vec3): void;
}

/** The glue module; `default` is wasm-bindgen's init. */
export interface R3vModule {
  default(input: { module_or_path: string }): Promise<unknown>;
  WgpuRenderer: { create_for_canvas(canvas: OffscreenCanvas): Promise<Renderer> };
  CpuTesselator: new () => Tesselator;
  OrbitCamera: new (target: Vec3, distance: number, yawDeg: number, pitchDeg: number) => Camera;
  UrdfDescription: { read_str(xml: string): UrdfDescription };
  UrdfRobot: { from_description(description: UrdfDescription): UrdfRobot };
  Mesh: {
    read_stl_bytes(bytes: ArrayBuffer): Mesh;
    /** A box, sphere, cylinder or capsule; not for a mesh file. */
    from_geometry(geometry: UrdfGeometry): Mesh;
  };
}

/** What a scene module gets. */
export interface RendererApi {
  r3v: R3vModule;
  renderer: Renderer;
  /** The voxel layers; the layer.* messages change the same ones. */
  layers: VoxelLayers;
  /** Draws a frame soon; call it after a change made outside of handle(). */
  /** Colors untinted voxels by height, or else by the distance from the camera. */
  setHeightColoring(on: boolean): void;
  /** The height of the rover in the renderer's world, meters; null when it is not known. */
  setLevelHeight(height: number | null): void;
  invalidate(): void;
  /** The view projection of the picture, by columns (CameraState.view_proj). */
  viewProj(): ArrayLike<number>[];
  /** Sends the page a { type: "module" } event of this module. */
  send(payload: unknown): void;
  /**
   * Reports an error of work that goes on after handle() returned, as one thrown by handle() is: a
   * trap of the wasm module stops the scene, anything else is a note beside the picture.
   */
  report(e: unknown): void;
  /** Work of this module was done without an error: its "request_failed" note goes away. */
  recovered(): void;
}

export interface SceneModule {
  /** A { type: "module" } message for this module; a frame is drawn after it. */
  handle(payload: unknown): void;
}
