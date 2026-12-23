// The voxels of FULL bytes (docs/data-formats.md "Voxel stream") for the CPU: views over the
// 32784 byte groups of 64 x 64 x 64 voxels, brought forward with DELTA blocks. A voxel (i, j, k)
// covers [i, i + 1) * voxelSize on each axis of the renderer's Y-up world.

const GROUP_BYTES = 32_784;
const KEY_BYTES = 16;
const GROUP_EDGE = 64;
const BLOCK_BYTES = 16;

/** The bits of a page coordinate (0 to 15) spread to every third bit, for the Morton order. */
const SPREAD = Array.from(
  { length: 16 },
  (_, v) => (v & 1) | ((v & 2) << 2) | ((v & 4) << 4) | ((v & 8) << 6),
);

type Triple = [number, number, number];

/** Byte and bit of the 32 bit word of a voxel in its group. */
function wordOf(i: number, j: number, k: number): [number, number] {
  const [x, y, z] = [i & 63, j & 63, k & 63];
  const page = SPREAD[x >> 2]! | (SPREAD[y >> 2]! << 1) | (SPREAD[z >> 2]! << 2);
  // a page is a 64 bit word: two blocks of 4 x 4 x 2 voxels, the lower z first
  const offset = KEY_BYTES + 8 * page + (z & 2 ? 4 : 0);
  return [offset, (x & 3) | ((y & 3) << 2) | ((z & 1) << 4)];
}

export class VoxelGrid {
  private readonly groups = new Map<string, DataView>();
  /** The box of all groups in voxels, max excluded; empty while there is no group. */
  readonly min: Triple = [Infinity, Infinity, Infinity];
  readonly max: Triple = [-Infinity, -Infinity, -Infinity];

  constructor(
    full: ArrayBuffer,
    readonly voxelSize: number,
  ) {
    for (let at = 0; at + GROUP_BYTES <= full.byteLength; at += GROUP_BYTES) {
      const view = new DataView(full, at, GROUP_BYTES);
      this.add([view.getInt32(0, true), view.getInt32(4, true), view.getInt32(8, true)], view);
    }
  }

  has(i: number, j: number, k: number): boolean {
    const group = this.groups.get(`${i >> 6},${j >> 6},${k >> 6}`);
    if (!group) return false;
    const [offset, bit] = wordOf(i, j, k);
    return ((group.getUint32(offset, true) >>> bit) & 1) === 1;
  }

  /** Applies DELTA blocks: each replaces the mask of its place. */
  apply(blocks: Uint8Array): void {
    const view = new DataView(blocks.buffer, blocks.byteOffset, blocks.byteLength);
    for (let at = 0; at < blocks.byteLength; at += BLOCK_BYTES) {
      const [x, y, z] = [
        view.getInt32(at, true),
        view.getInt32(at + 4, true),
        view.getInt32(at + 8, true),
      ];
      const mask = view.getUint32(at + 12, true);
      const key: Triple = [x >> 6, y >> 6, z >> 6];
      let group = this.groups.get(key.join());
      if (!group) {
        if (mask === 0) continue;
        group = new DataView(new ArrayBuffer(GROUP_BYTES));
        this.add(key, group);
      }
      group.setUint32(wordOf(x, y, z)[0], mask, true);
    }
  }

  private add(key: Triple, group: DataView): void {
    this.groups.set(key.join(), group);
    for (const axis of [0, 1, 2] as const) {
      this.min[axis] = Math.min(this.min[axis], key[axis] * GROUP_EDGE);
      this.max[axis] = Math.max(this.max[axis], (key[axis] + 1) * GROUP_EDGE);
    }
  }
}
