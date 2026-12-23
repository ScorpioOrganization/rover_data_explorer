// Bytes of the voxel endpoints (docs/data-formats.md "Voxel stream", docs/api.md "Voxel
// endpoints") for tests.

/** x, y, z and the mask of a DELTA block. */
export type Block = [x: number, y: number, z: number, mask: number];

/** DELTA blocks of 16 bytes. */
export function blockBytes(...blocks: Block[]): Uint8Array {
  const view = new DataView(new ArrayBuffer(16 * blocks.length));
  blocks.forEach(([x, y, z, mask], i) => {
    view.setInt32(16 * i, x, true);
    view.setInt32(16 * i + 4, y, true);
    view.setInt32(16 * i + 8, z, true);
    view.setUint32(16 * i + 12, mask, true);
  });
  return new Uint8Array(view.buffer);
}

/** The blocks of DELTA bytes. */
export function blocksOf(bytes: Uint8Array): Block[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: bytes.byteLength / 16 }, (_, i) => [
    view.getInt32(16 * i, true),
    view.getInt32(16 * i + 4, true),
    view.getInt32(16 * i + 8, true),
    view.getUint32(16 * i + 12, true),
  ]);
}

/** The body of /deltas: per record a time and its blocks, or null for a history break. */
export function deltaBytes(...records: [tNs: bigint, blocks: Block[] | null][]): ArrayBuffer {
  const size = records.reduce((n, [, blocks]) => n + 12 + 16 * (blocks?.length ?? 0), 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [tNs, blocks] of records) {
    view.setBigInt64(at, tNs, true);
    view.setUint32(at + 8, blocks ? blocks.length : 0xffffffff, true);
    if (blocks) out.set(blockBytes(...blocks), at + 12);
    at += 12 + 16 * (blocks?.length ?? 0);
  }
  return out.buffer;
}

/** FULL groups of 32784 bytes that hold the blocks; coordinates of a key are those >> 6. */
export function fullBytes(...blocks: Block[]): Uint8Array {
  const groups = new Map<string, DataView>();
  for (const [x, y, z, mask] of blocks) {
    const key = [x >> 6, y >> 6, z >> 6];
    let view = groups.get(String(key));
    if (!view) {
      view = new DataView(new ArrayBuffer(16 + 8 * 4096));
      for (const [i, k] of key.entries()) view.setInt32(4 * i, k, true);
      groups.set(String(key), view);
    }
    // a page of 4 x 4 x 4 voxels is two blocks; pages are in Morton order, x in the lowest bit
    const [px, py, pz] = [(x & 63) >> 2, (y & 63) >> 2, (z & 63) >> 2];
    let page = 0;
    for (let i = 0; i < 4; i++) {
      page |= ((px >> i) & 1) << (3 * i);
      page |= ((py >> i) & 1) << (3 * i + 1);
      page |= ((pz >> i) & 1) << (3 * i + 2);
    }
    view.setUint32(16 + 8 * page + (z & 2 ? 4 : 0), mask, true);
  }
  const out = new Uint8Array(groups.size * 32_784);
  [...groups.values()].forEach((v, i) => out.set(new Uint8Array(v.buffer), i * 32_784));
  return out;
}
