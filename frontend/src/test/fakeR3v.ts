// A fake of the r3v-renderer glue (worker/rendererApi.ts) that records the calls.
import { vi } from "vitest";
import type { R3vModule } from "../scene3d/worker/rendererApi";

export function fakeR3v() {
  let lines = 0;
  const renderer = {
    configure: vi.fn(),
    set_frame_transform: vi.fn(),
    create_grid: vi.fn(() => 0),
    create_line_strip: vi.fn(() => lines++),
    update_line_strip: vi.fn(),
    remove_line_strip: vi.fn(),
    present: vi.fn(() => true),
    update_geometry_layer: vi.fn(),
    clear_geometry_layer: vi.fn(),
    set_geometry_layer_color: vi.fn(),
    set_geometry_layer_visible: vi.fn(),
  };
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
    get_state = vi.fn((aspect: number) => ({ aspect }));
    with_clip_planes = () => this;
    constructor() {
      cameras.push(this);
    }
  }
  const r3v = {
    WgpuRenderer: { create_for_canvas: vi.fn(() => Promise.resolve(renderer)) },
    CpuTesselator: FakeTesselator,
    OrbitCamera: FakeCamera,
  } as unknown as R3vModule;
  return { r3v, renderer, tesselators, cameras };
}
