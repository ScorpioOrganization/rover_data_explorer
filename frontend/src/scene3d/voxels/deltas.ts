// The delta records of the voxel API (docs/api.md "Voxel endpoints") and the part of their blocks
// a cropped layer takes: the endpoint sends the blocks of the whole map.
import type { CropBox } from "./lod";

const RECORD_BYTES = 12;
const BLOCK_BYTES = 16;
/** `n` of a record that marks a break of the history. */
const BREAK = 0xffffffff;

export interface DeltaRecord {
  tNs: bigint;
  /** DELTA blocks; null for a break: the map has to be fetched again. */
  blocks: Uint8Array | null;
}

export function parseDeltas(bytes: ArrayBuffer): DeltaRecord[] {
  const view = new DataView(bytes);
  const records: DeltaRecord[] = [];
  let at = 0;
  while (at < bytes.byteLength) {
    // a read beyond the end throws RangeError
    const tNs = view.getBigInt64(at, true);
    const n = view.getUint32(at + 8, true);
    at += RECORD_BYTES;
    if (n === BREAK) {
      records.push({ tNs, blocks: null });
    } else {
      records.push({ tNs, blocks: new Uint8Array(bytes, at, n * BLOCK_BYTES) });
      at += n * BLOCK_BYTES;
    }
  }
  return records;
}

/** The bits of a block mask (lx | ly << 2 | lz << 4) of the voxels at `local` of `axis`. */
const AXIS_BITS = [
  [0x11111111, 0x22222222, 0x44444444, 0x88888888],
  [0x000f000f, 0x00f000f0, 0x0f000f00, 0xf000f000],
  [0x0000ffff, 0xffff0000],
] as const;

/**
 * The blocks as a layer cropped to `box` holds them: only the voxels of its side, by the rule of
 * the server (a voxel is inside when its centre is, borders included). Blocks without any voxel on
 * that side are left out.
 */
export function cropBlocks(
  blocks: Uint8Array,
  voxelSize: number,
  box: CropBox,
  mode: "inside" | "outside",
): Uint8Array {
  const from = new DataView(blocks.buffer, blocks.byteOffset, blocks.byteLength);
  const out = new Uint8Array(blocks.byteLength);
  const to = new DataView(out.buffer);
  let length = 0;
  for (let at = 0; at < blocks.byteLength; at += BLOCK_BYTES) {
    let inside = -1;
    AXIS_BITS.forEach((bits, axis) => {
      const origin = from.getInt32(at + 4 * axis, true);
      let along = 0;
      bits.forEach((bit, local) => {
        const centre = (origin + local + 0.5) * voxelSize;
        if (centre >= (box.min[axis] ?? 0) && centre <= (box.max[axis] ?? 0)) along |= bit;
      });
      inside &= along;
    });
    const kept = mode === "inside" ? inside : ~inside;
    if (kept === 0) continue;
    out.set(blocks.subarray(at, at + 12), length);
    to.setUint32(length + 12, (from.getUint32(at + 12, true) & kept) >>> 0, true);
    length += BLOCK_BYTES;
  }
  return out.subarray(0, length);
}

/** Voxels that are set in DELTA blocks. */
export function countVoxels(blocks: Uint8Array): number {
  const view = new DataView(blocks.buffer, blocks.byteOffset, blocks.byteLength);
  let count = 0;
  for (let at = 12; at < blocks.byteLength; at += 16) {
    let mask = view.getUint32(at, true);
    mask -= (mask >>> 1) & 0x55555555;
    mask = (mask & 0x33333333) + ((mask >>> 2) & 0x33333333);
    count += Math.imul((mask + (mask >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
  }
  return count;
}
