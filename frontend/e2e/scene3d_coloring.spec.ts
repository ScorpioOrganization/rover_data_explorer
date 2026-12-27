// How the voxel map of the 3D view is coloured: the level the height colours start from, on the map
// or following a link of the rover, and how fast they change. On the session of the case
// voxels_rover, whose rover stands at height 0.5. Skipped without a WebGPU adapter.
import { copyFile, readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { ingestAndOpen, newView, resetSessionNamed } from "./helpers";

const NAME = "00000000000000000044_2026-11-29_10_00_00";
const LENGTH_S = 20;

test.beforeEach(async ({ page, request }) => {
  await page.goto("/");
  const adapter = await page.evaluate(async () =>
    navigator.gpu ? (await navigator.gpu.requestAdapter()) !== null : false,
  );
  if (!adapter) console.log("skipped: no WebGPU adapter");
  test.skip(!adapter, "no WebGPU adapter");
  await resetSessionNamed(request, NAME);
});

/** Opens the session with a new 3D view, close enough to see the small map. */
async function open3d(page: Page): Promise<void> {
  await ingestAndOpen(page, NAME);
  await newView(page);
  await page.getByRole("combobox", { name: "Mark" }).selectOption("3d");
  await expect(page.locator(".rde-scene3d")).toHaveAttribute("data-status", "ready", {
    timeout: 30_000,
  });
  await page.getByTestId("scene3d-surface").hover();
  await page.mouse.wheel(0, -1000);
}

/** Clicks the timeline at a time in seconds after the start. */
async function seek(page: Page, seconds: number): Promise<void> {
  const box = await page.getByTestId("timeline-brush").boundingBox();
  if (!box) throw new Error("the timeline is not shown");
  await page.mouse.click(box.x + (box.width * seconds) / LENGTH_S, box.y + box.height / 2);
}

interface Difference {
  width: number;
  height: number;
  count: number;
  /** The middle of the pixels that differ. */
  x: number;
  y: number;
}

/** Exports the view and returns the PNG as base64. */
async function picture(page: Page, name: string): Promise<string> {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "PNG image" }).click();
  const path = await (await download).path();
  // kept for a look at the pictures
  await copyFile(path, test.info().outputPath(`${name}.png`));
  return (await readFile(path)).toString("base64");
}

/** The pixels of `b` that are not those of `a`. */
function difference(page: Page, a: string, b: string): Promise<Difference> {
  return page.evaluate(
    async (pngs) => {
      const read = async (png: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height);
      };
      const [p, q] = await Promise.all(pngs.map(read));
      if (!p || !q || p.width !== q.width || p.height !== q.height) throw new Error("sizes differ");
      const [u, v] = [new Uint32Array(p.data.buffer), new Uint32Array(q.data.buffer)];
      let [count, x, y] = [0, 0, 0];
      for (let i = 0; i < u.length; i++) {
        if (u[i] === v[i]) continue;
        count++;
        x += i % p.width;
        y += Math.floor(i / p.width);
      }
      return { width: p.width, height: p.height, count, x: x / count, y: y / count };
    },
    [a, b],
  );
}

const choose = (page: Page, name: string, value: string) =>
  page.getByRole("combobox", { name, exact: true }).selectOption(value);
const enter = (page: Page, name: string, value: string) =>
  page.getByRole("spinbutton", { name, exact: true }).fill(value);

/** Exports until the picture differs from `than`, or with `same` until it is that one again. */
async function changed(page: Page, than: string, name: string, same = false): Promise<string> {
  let last = "";
  await expect
    .poll(async () => {
      last = await picture(page, name);
      const { count } = await difference(page, than, last);
      return same ? count === 0 : count > 500;
    })
    .toBe(true);
  return last;
}

test("level 0 and the speed of the colours change the picture", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => void (m.type() === "error" && errors.push(m.text())));
  page.on("pageerror", (e) => errors.push(e.message));
  await open3d(page);
  await page.getByRole("switch", { name: "Show robot" }).click();
  await page.getByRole("switch", { name: "Show path" }).click();
  await page.getByRole("switch", { name: "Show markers" }).click();
  await seek(page, 2.2);
  const voxels = page.getByTestId("scene3d-voxels");
  await expect(voxels).toHaveAttribute("data-state", "shown");
  await expect(voxels).toHaveAttribute("data-current", "true");
  // the overlays and the playhead settle: two exports of the same picture
  let first = await picture(page, "map");
  await expect
    .poll(async () => {
      const next = await picture(page, "map");
      const { count } = await difference(page, first, next);
      first = next;
      return count;
    })
    .toBe(0);

  await enter(page, "Level 0 offset (m)", "1");
  await changed(page, first, "offset");
  await enter(page, "Level 0 offset (m)", "0");
  await changed(page, first, "offset-back", true);

  await enter(page, "Color change speed", "6");
  await changed(page, first, "speed");
  await enter(page, "Color change speed", "1");
  await changed(page, first, "speed-back", true);

  // the rover, with its model hidden, stands at height 0.5
  await choose(page, "Level 0", "rover");
  const rover = await changed(page, first, "rover");
  await choose(page, "Rover part", "gps_link");
  await changed(page, rover, "rover-gps-link");
  await choose(page, "Rover part", "base_footprint");
  await changed(page, rover, "rover-back", true);
  // half a metre below the rover is height 0 of the map
  await enter(page, "Level 0 offset (m)", "-0.5");
  await changed(page, first, "rover-as-map", true);
  expect(errors).toEqual([]);
});
