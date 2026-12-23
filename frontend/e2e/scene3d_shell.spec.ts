// The shell of the 3D view (M6.8): the fallback without WebGPU, and a frame drawn by the render
// worker and exported as PNG where there is an adapter. drive_short_v3 has no voxel data, so the
// view is chosen as a mark and shows the ground grid.
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { SESSION_NAME, ingestAndOpen, newView, resetSession } from "./helpers";

/** Opens the session and turns a new view into a 3D view. */
async function open3d(page: Page): Promise<void> {
  await ingestAndOpen(page, SESSION_NAME);
  await newView(page);
  await page.getByRole("combobox", { name: "Mark" }).selectOption("3d");
  await expect(page.locator('[data-kind="scene3d"]')).toBeVisible();
}

/** Errors of the page and of its workers. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

test.beforeEach(async ({ request }) => {
  await resetSession(request);
});

test("scene3d shows the fallback without WebGPU", async ({ page }) => {
  await page.addInitScript(() => {
    delete (Navigator.prototype as { gpu?: unknown }).gpu;
  });
  const errors = collectErrors(page);
  await open3d(page);
  await expect(page.getByText("The 3D view cannot run here")).toBeVisible();
  await page.getByRole("button", { name: "Open Map 2D" }).click();
  await expect(page.locator('[data-kind="map2d"]')).toBeVisible();
  expect(errors).toEqual([]);
});

test("scene3d draws a frame on an adapter", async ({ page }) => {
  await page.goto("/");
  const adapter = await page.evaluate(async () =>
    navigator.gpu ? (await navigator.gpu.requestAdapter()) !== null : false,
  );
  if (!adapter) console.log("skipped: no WebGPU adapter");
  test.skip(!adapter, "no WebGPU adapter");

  const errors = collectErrors(page);
  await open3d(page);
  const scene = page.locator(".rde-scene3d");
  await expect(scene).toHaveAttribute("data-status", "ready", { timeout: 30_000 });
  const surface = page.getByTestId("scene3d-surface");
  await surface.hover();
  await page.mouse.down();
  await page.mouse.move(900, 500, { steps: 4 });
  await page.mouse.up();
  await page.mouse.wheel(0, 200);

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "PNG image" }).click();
  const path = await (await download).path();
  await test.info().attach("scene3d.png", { path, contentType: "image/png" });
  const png = (await readFile(path)).toString("base64");
  const picture = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    return {
      width: image.width,
      height: image.height,
      colors: new Set(new Uint32Array(pixels.buffer)).size,
    };
  }, png);

  const box = await surface.boundingBox();
  expect(Math.abs(picture.width - (box?.width ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs(picture.height - (box?.height ?? 0))).toBeLessThanOrEqual(1);
  expect(picture.colors).toBeGreaterThan(2);
  await expect(scene).toHaveAttribute("data-status", "ready");
  expect(errors).toEqual([]);
});

test("scene3d reports a lost device on an idle scene and reloads", async ({ page, context }) => {
  // keeps the devices the worker asks for, so the test can destroy one
  await context.route("**/r3v/r3v_renderer.js", async (route) => {
    const response = await route.fetch();
    const keep = `
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await request.apply(this, args);
        (self.testDevices ??= []).push(device);
        return device;
      };
    `;
    await route.fulfill({
      response,
      body: `if (self.GPUAdapter) {${keep}}\n${await response.text()}`,
    });
  });
  await page.goto("/");
  const adapter = await page.evaluate(async () =>
    navigator.gpu ? (await navigator.gpu.requestAdapter()) !== null : false,
  );
  if (!adapter) console.log("skipped: no WebGPU adapter");
  test.skip(!adapter, "no WebGPU adapter");

  await open3d(page);
  const scene = page.locator(".rde-scene3d");
  await expect(scene).toHaveAttribute("data-status", "ready", { timeout: 30_000 });
  const [worker] = page.workers().filter((w) => w.url().includes("renderWorker"));
  if (!worker) throw new Error("no render worker");
  const destroyed = await worker.evaluate(() => {
    const devices = (self as unknown as { testDevices?: GPUDevice[] }).testDevices ?? [];
    devices.forEach((d) => d.destroy());
    return devices.length;
  });
  expect(destroyed).toBeGreaterThan(0);

  await expect(scene.getByRole("alert")).toContainText("The graphics device was lost");
  await page.getByRole("button", { name: "Reload the 3D view" }).click();
  await expect(scene).toHaveAttribute("data-status", "ready", { timeout: 30_000 });
});
