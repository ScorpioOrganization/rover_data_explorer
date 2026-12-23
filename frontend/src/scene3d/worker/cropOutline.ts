// The edges of the full detail crop box as line strips.
import type { Vec3 } from "../protocol";
import type { CropBox } from "../voxels/lod";
import type { LineDescription, Renderer } from "./rendererApi";

const COLOR: Vec3 = [0.95, 0.75, 0.3];
const WIDTH_PX = 2;

/** The 12 edges: from a corner along each axis whose side it is on the lower end of. */
function edgesOf({ min, max }: CropBox): Vec3[][] {
  const corner = (bits: number) =>
    min.map((low, axis) => ((bits >> axis) & 1 ? max[axis] : low)) as Vec3;
  const edges: Vec3[][] = [];
  for (let from = 0; from < 8; from++) {
    for (const along of [1, 2, 4]) {
      if (!(from & along)) edges.push([corner(from), corner(from | along)]);
    }
  }
  return edges;
}

export class CropOutline {
  private lines: number[] = [];

  constructor(private readonly renderer: Renderer) {}

  /** Moves the outline to `box`; null removes it. */
  draw(box: CropBox | null): void {
    if (!box) {
      this.lines.splice(0).forEach((id) => this.renderer.remove_line_strip(id));
      return;
    }
    const edges = edgesOf(box).map((points): LineDescription => ({
      points,
      colors: [COLOR],
      width_px: WIDTH_PX,
      // the voxels hide the edges behind them
      depth_test: true,
    }));
    if (this.lines.length === 0) {
      this.lines = edges.map((edge) => this.renderer.create_line_strip(edge));
    } else {
      this.lines.forEach((id, i) => {
        const edge = edges[i];
        if (edge) this.renderer.update_line_strip(id, edge);
      });
    }
  }
}
