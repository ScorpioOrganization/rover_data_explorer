// Spike of the committed r3v-renderer wasm (public/r3v/, tools/build_r3v_renderer.sh): a module
// worker loads the glue from the app, draws one voxel block on an OffscreenCanvas and reads a
// frame back. Without a WebGPU adapter only the loading of the module is checked and the test is
// skipped with the reason.
import { expect, test } from "@playwright/test";

/** What the worker answers. `error` is set when anything threw. */
type Answer = { adapter: boolean; presented?: boolean; colors?: number; error?: string };

// The worker is plain JavaScript in a Blob URL: the app has no scene worker yet. The glue is
// imported by its full URL, so no bundler rewrites it.
const WORKER = `
self.onmessage = async ({ data: origin }) => {
  try {
    const rr = await import(origin + "/r3v/r3v_renderer.js");
    await rr.default();
    if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) {
      self.postMessage({ adapter: false });
      return;
    }
    const size = 64;
    const configuration = new rr.WgpuRendererConfiguration(size, size);
    const camera = new rr.OrbitCamera([2, 2, 1], 10, 30, 30);
    const state = camera.get_state(1);
    // One full 4x4x2 block at the origin, voxels of size 1.
    const upload = (renderer) => {
      const tesselator = new rr.CpuTesselator();
      tesselator.configure(new rr.CpuTesselatorConfiguration(1));
      tesselator.update_input_geometry([new rr.PointI(0, 0, 0, 2 ** 32 - 1)]);
      renderer.update_geometry(tesselator.get_output_geometry_delta());
    };

    const onCanvas = await rr.WgpuRenderer.create_for_canvas(new OffscreenCanvas(size, size));
    onCanvas.configure(configuration);
    upload(onCanvas);
    const presented = onCanvas.present(state);

    // A canvas renderer cannot read frames back, a second one does.
    const offScreen = await rr.WgpuRenderer.create();
    offScreen.configure(configuration);
    upload(offScreen);
    const frame = new Uint8Array(size * size * 4);
    // Frames are read back one call late.
    await offScreen.render_rgba(state, frame);
    await offScreen.render_rgba(state, frame);
    const colors = new Set(new Uint32Array(frame.buffer)).size;

    self.postMessage({ adapter: true, presented, colors });
  } catch (error) {
    self.postMessage({ adapter: false, error: String(error?.stack ?? error) });
  }
};
`;

test("a module worker loads r3v-renderer and draws a voxel block", async ({ page }) => {
  await page.goto("/");
  const answer = await page.evaluate(
    (source) =>
      new Promise<Answer>((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
        const worker = new Worker(url, { type: "module" });
        worker.onmessage = (event) => resolve(event.data as Answer);
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage(location.origin);
      }),
    WORKER,
  );

  expect(answer.error).toBeUndefined();
  if (!answer.adapter) {
    const reason = await page.evaluate(async () => {
      if (!navigator.gpu) return "navigator.gpu is undefined";
      return (await navigator.gpu.requestAdapter()) === null
        ? "requestAdapter() is null"
        : "the page has an adapter but the worker has none";
    });
    expect(["navigator.gpu is undefined", "requestAdapter() is null"]).toContain(reason);
    console.log(`skipped: no WebGPU adapter (${reason})`);
    test.skip(true, `no WebGPU adapter (${reason})`);
  }
  expect(answer.presented).toBe(true);
  expect(answer.colors).toBeGreaterThan(2);
});
