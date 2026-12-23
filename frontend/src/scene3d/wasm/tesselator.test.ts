// @vitest-environment node
// The tesselator of the committed r3v-renderer wasm with the bytes the voxel endpoints send: what
// worker/layers.ts and worker/voxelModule.ts rely on. It needs no GPU.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { blockBytes, fullBytes, type Block } from "../../test/voxelBytes";
import type { R3vModule } from "../worker/rendererApi";

const dir = join(import.meta.dirname, "../../../public/r3v");
let r3v: R3vModule;

beforeAll(async () => {
  const glue = pathToFileURL(join(dir, "r3v_renderer.js")).href;
  r3v = (await import(/* @vite-ignore */ glue)) as R3vModule;
  const wasm = readFileSync(join(dir, "r3v_renderer_bg.wasm"));
  await r3v.default({ module_or_path: wasm as unknown as string });
});

/** The triangles of every chunk of the next output, as text. */
function output(t: InstanceType<R3vModule["CpuTesselator"]>): string[] {
  const delta = t.get_output_geometry_delta(undefined);
  if (!delta) return [];
  const chunk = (i: number) => (delta as unknown as { chunk(i: number): object }).chunk(i);
  const out = Array.from({ length: delta.length }, (_, i) =>
    JSON.stringify(chunk(i), (_k, v: unknown) =>
      ArrayBuffer.isView(v) ? Array.from(v as unknown as number[]) : v,
    ),
  );
  delta.free();
  return out.sort();
}

function tesselator() {
  const t = new r3v.CpuTesselator();
  t.configure({ voxel_size: 0.1 });
  return t;
}

const map: Block[] = [
  [0, 0, 0, 0xffff],
  [4, 0, 0, 0xffff],
  [-4, 8, 2, 1],
];

describe("r3v tesselator", () => {
  it("gives the same triangles for a map and for an empty one brought there with deltas", () => {
    const full = tesselator();
    full.replace_input_bytes(fullBytes(...map));
    const steps = tesselator();
    steps.replace_input_bytes(fullBytes());
    steps.update_input_bytes(blockBytes(...map));
    const triangles = output(full);
    expect(triangles.length).toBeGreaterThan(0);
    expect(output(steps)).toEqual(triangles);
  });

  it("takes the last of several blocks of one place", () => {
    const twice = tesselator();
    twice.update_input_bytes(
      blockBytes([0, 0, 0, 0xf], [4, 0, 0, 0], [0, 0, 0, 0xffff], [4, 0, 0, 1]),
    );
    const once = tesselator();
    once.update_input_bytes(blockBytes([0, 0, 0, 0xffff], [4, 0, 0, 1]));
    const triangles = output(once);
    expect(output(twice)).toEqual(triangles);
    const other = tesselator();
    other.update_input_bytes(blockBytes([0, 0, 0, 0xf], [4, 0, 0, 1]));
    expect(output(other)).not.toEqual(triangles);
  });

  it("drops what a replaced map no longer has", () => {
    const t = tesselator();
    t.replace_input_bytes(fullBytes(...map));
    expect(output(t).length).toBeGreaterThan(0);
    t.replace_input_bytes(new Uint8Array());
    // the chunks come once more, without triangles
    const emptied = output(t);
    expect(emptied.length).toBeGreaterThan(0);
    t.replace_input_bytes(new Uint8Array());
    expect(output(t)).toEqual([]);
    t.free();
  });
});
