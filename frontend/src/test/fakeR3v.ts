// A fake of the r3v-renderer glue (worker/rendererApi.ts) that records the calls.
import { vi } from "vitest";
import type { R3vModule, UrdfDescription } from "../scene3d/worker/rendererApi";

export function fakeR3v() {
  let lines = 0;
  let assets = 0;
  let markers = 0;
  const renderer = {
    configure: vi.fn(),
    set_frame_transform: vi.fn(),
    create_grid: vi.fn(() => 0),
    create_line_strip: vi.fn(() => lines++),
    update_line_strip: vi.fn(),
    remove_line_strip: vi.fn(),
    present: vi.fn(() => true),
    frame_done: vi.fn(() => Promise.resolve()),
    update_geometry_layer: vi.fn(),
    clear_geometry_layer: vi.fn(),
    set_geometry_layer_color: vi.fn(),
    set_geometry_layer_visible: vi.fn(),
    set_geometry_layer_opacity: vi.fn(),
    create_markers: vi.fn(() => markers++),
    update_markers: vi.fn(),
    remove_markers: vi.fn(),
    upload_asset: vi.fn((): number[] => [assets++]),
    remove_asset: vi.fn(),
    set_asset_transform: vi.fn(),
    set_asset_visibility: vi.fn(),
    set_asset_color: vi.fn(),
  };
  const meshes: { free: ReturnType<typeof vi.fn> }[] = [];
  const mesh = () => {
    const m = { free: vi.fn() };
    meshes.push(m);
    return m;
  };
  /** Robots whose visual i of a link lies at x = i on it, the link number n at z = n. */
  const robots: { feed_sensor_input: ReturnType<typeof vi.fn> }[] = [];
  const tesselators: FakeTesselator[] = [];
  const cameras: FakeCamera[] = [];
  class FakeTesselator {
    configure = vi.fn();
    replace_input_bytes = vi.fn();
    update_input_bytes = vi.fn();
    get_output_geometry_delta = vi.fn(() => ({ length: 3, free: vi.fn() }));
    free = vi.fn();
    constructor() {
      tesselators.push(this);
    }
  }
  class FakeCamera {
    look_at = vi.fn();
    get_state = vi.fn((aspect: number): object => ({ aspect }));
    with_clip_planes = () => this;
    constructor() {
      cameras.push(this);
    }
  }
  const r3v = {
    WgpuRenderer: { create_for_canvas: vi.fn(() => Promise.resolve(renderer)) },
    CpuTesselator: FakeTesselator,
    OrbitCamera: FakeCamera,
    Mesh: { read_stl_bytes: vi.fn(mesh), from_geometry: vi.fn(mesh) },
    UrdfDescription: { read_str: vi.fn() },
    UrdfRobot: {
      from_description: vi.fn((description: UrdfDescription) => {
        const visuals = Object.fromEntries(
          description.links.map((link, n) => [
            link.name,
            link.visuals.map((_, i) => ({ linear: [i, 0, n], rotational: [0, 0, 0, 1] })),
          ]),
        );
        // the origin of link number n lies at x = n, z = n
        const origins = new Map(description.links.map((link, n) => [link.name, [n, 0, n]]));
        const robot = {
          feed_sensor_input: vi.fn(() => ({
            visuals,
            get_link_origin: (link: string) => origins.get(link),
            free: vi.fn(),
          })),
        };
        robots.push(robot);
        return robot;
      }),
    },
  } as unknown as R3vModule;
  return { r3v, renderer, tesselators, cameras, meshes, robots };
}
