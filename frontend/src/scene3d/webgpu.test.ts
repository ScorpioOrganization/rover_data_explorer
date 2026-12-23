import { beforeEach, describe, expect, it, vi } from "vitest";
import { detectWebGpu } from "./webgpu";

const adapterGpu = (adapter: unknown) =>
  ({ requestAdapter: () => Promise.resolve(adapter) }) as unknown as GPU;

beforeEach(() => {
  vi.stubGlobal("OffscreenCanvas", class {});
  Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {
    configurable: true,
    value: () => ({}),
  });
});

describe("detectWebGpu", () => {
  it("reports no-navigator-gpu when the browser has none", async () => {
    expect(await detectWebGpu({ secure: true, gpu: undefined })).toEqual({
      ok: false,
      reason: "no-navigator-gpu",
    });
  });

  it("reports no-adapter when requestAdapter resolves null", async () => {
    expect(await detectWebGpu({ secure: true, gpu: adapterGpu(null) })).toEqual({
      ok: false,
      reason: "no-adapter",
    });
  });

  it("reports no-adapter when requestAdapter rejects", async () => {
    const gpu = { requestAdapter: () => Promise.reject(new Error("blocked")) } as unknown as GPU;
    expect(await detectWebGpu({ secure: true, gpu })).toEqual({ ok: false, reason: "no-adapter" });
  });

  it("reports no-offscreen-canvas without OffscreenCanvas", async () => {
    vi.stubGlobal("OffscreenCanvas", undefined);
    expect(await detectWebGpu({ secure: true, gpu: adapterGpu({}) })).toEqual({
      ok: false,
      reason: "no-offscreen-canvas",
    });
  });

  it("is ok with an adapter", async () => {
    expect(await detectWebGpu({ secure: true, gpu: adapterGpu({}) })).toEqual({ ok: true });
  });

  it("reports insecure-context before anything else", async () => {
    vi.stubGlobal("OffscreenCanvas", undefined);
    expect(await detectWebGpu({ secure: false, gpu: undefined })).toEqual({
      ok: false,
      reason: "insecure-context",
    });
  });
});
