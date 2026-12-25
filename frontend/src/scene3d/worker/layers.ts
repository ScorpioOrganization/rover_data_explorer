// The voxel layers of the scene: each geometry layer of the renderer has a tesselator of its own.
import { VoxelGrid } from "../picking/VoxelGrid";
import type { ErrorCode, Vec3 } from "../protocol";
import type { R3vModule, Renderer, Tesselator } from "./rendererApi";

/** An error the page has a text of its own for. */
export class Refused extends Error {
  constructor(
    readonly code: ErrorCode,
    text: string,
  ) {
    super(text);
  }
}

interface Layer {
  tesselator: Tesselator;
  voxelSize: number;
  chunks: number;
  /** The voxels of the map, on the CPU for picking; null before the first one. */
  grid: VoxelGrid | null;
  visible: boolean;
}

export class VoxelLayers {
  private readonly layers = new Map<number, Layer>();

  constructor(
    private readonly r3v: R3vModule,
    private readonly renderer: Renderer,
  ) {}

  /**
   * Draws the map of the FULL groups in layer `id`, in one colour or by height (tint null). A layer
   * with an opacity below 1 lies over the map and is not picked. Throws
   * Refused "layer_too_large", with the layer cleared, when it does not fit the GPU.
   */
  replace(
    id: number,
    full: ArrayBuffer,
    voxelSize: number,
    tint: Vec3 | null,
    visible = true,
    opacity = 1,
  ) {
    // chunks of another voxel size are not replaced by key, so the layer starts over
    if (this.layers.get(id)?.voxelSize !== voxelSize) this.clear(id);
    let layer = this.layers.get(id);
    if (!layer) {
      const tesselator = new this.r3v.CpuTesselator();
      tesselator.configure({ voxel_size: voxelSize });
      layer = { tesselator, voxelSize, chunks: 0, grid: null, visible };
      this.layers.set(id, layer);
    }
    layer.chunks = 0;
    layer.visible = visible;
    layer.grid = opacity < 1 ? null : new VoxelGrid(full, voxelSize);
    layer.tesselator.replace_input_bytes(new Uint8Array(full));
    this.renderer.set_geometry_layer_color(id, tint);
    // the renderer keeps it over a clear: only a translucent layer sets it, on an id of its own
    if (opacity < 1) this.renderer.set_geometry_layer_opacity(id, opacity);
    this.renderer.set_geometry_layer_visible(id, visible);
    this.upload(id, layer);
  }

  /** Hides or shows a layer that has a map. */
  setVisible(id: number, visible: boolean): void {
    const layer = this.layers.get(id);
    if (!layer) return;
    layer.visible = visible;
    this.renderer.set_geometry_layer_visible(id, visible);
  }

  /**
   * Applies DELTA blocks to the map of layer `id`; nothing happens without a map they could apply
   * to. Throws as replace.
   */
  update(id: number, blocks: Uint8Array): void {
    const layer = this.layers.get(id);
    if (!layer) return;
    layer.tesselator.update_input_bytes(blocks);
    layer.grid?.apply(blocks);
    this.upload(id, layer);
  }

  clear(id: number): void {
    const layer = this.layers.get(id);
    if (!layer) return;
    this.layers.delete(id);
    layer.tesselator.free();
    this.renderer.clear_geometry_layer(id);
  }

  /** The voxels of the layers that are seen. */
  grids(): VoxelGrid[] {
    return [...this.layers.values()].flatMap((l) => (l.visible && l.grid ? [l.grid] : []));
  }

  /** Chunks uploaded to layer `id` since its last replace. */
  chunks(id: number): number {
    return this.layers.get(id)?.chunks ?? 0;
  }

  private upload(id: number, layer: Layer): void {
    const delta = layer.tesselator.get_output_geometry_delta(undefined);
    if (!delta) return;
    const chunks = delta.length;
    try {
      this.renderer.update_geometry_layer(id, delta);
      layer.chunks += chunks;
    } catch (e) {
      // the tesselator counts these chunks as delivered, so the layer starts over
      this.clear(id);
      throw e instanceof RangeError ? new Refused("layer_too_large", e.message) : e;
    } finally {
      delta.free();
    }
  }
}
