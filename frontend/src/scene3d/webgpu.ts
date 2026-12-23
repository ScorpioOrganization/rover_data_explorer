// Whether this browser can draw the 3D view, and if not, why.

export type WebGpuStatus =
  | { ok: true }
  | {
      ok: false;
      reason: "insecure-context" | "no-navigator-gpu" | "no-adapter" | "no-offscreen-canvas";
    };

/**
 * Checks in the order of the reasons. `env` replaces the page's values in tests: `secure`
 * (window.isSecureContext) and `gpu` (navigator.gpu).
 */
export async function detectWebGpu(
  env: { secure?: boolean; gpu?: GPU | undefined } = {},
): Promise<WebGpuStatus> {
  // a browser offers no navigator.gpu over plain http, so this cause is told apart first
  const secure = env.secure ?? globalThis.isSecureContext !== false;
  if (!secure) return { ok: false, reason: "insecure-context" };
  const gpu = "gpu" in env ? env.gpu : globalThis.navigator?.gpu;
  if (!gpu) return { ok: false, reason: "no-navigator-gpu" };
  let adapter: unknown;
  try {
    adapter = await gpu.requestAdapter();
  } catch {
    adapter = null;
  }
  if (!adapter) return { ok: false, reason: "no-adapter" };
  if (
    typeof OffscreenCanvas === "undefined" ||
    !("transferControlToOffscreen" in HTMLCanvasElement.prototype)
  ) {
    return { ok: false, reason: "no-offscreen-canvas" };
  }
  return { ok: true };
}
