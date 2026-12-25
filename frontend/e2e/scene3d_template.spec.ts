// The template "3D map" (templates/map_3d.json): the map at the playhead, and the final map in a
// tab behind it. Only the tab in front has a renderer. Skipped, with the reason printed, without a
// WebGPU adapter.
import { expect, test, type Page } from "@playwright/test";
import { ingestAndOpen, resetSessionNamed } from "./helpers";

const NAME = "00000000000000000040_2026-11-29_10_00_00";

const voxels = (page: Page) => page.getByTestId("scene3d-voxels");
const renderers = (page: Page) => page.workers().filter((w) => w.url().includes("renderWorker"));

test.beforeEach(async ({ page, request }) => {
  await page.goto("/");
  const adapter = await page.evaluate(async () =>
    navigator.gpu ? (await navigator.gpu.requestAdapter()) !== null : false,
  );
  if (!adapter) console.log("skipped: no WebGPU adapter");
  test.skip(!adapter, "no WebGPU adapter");
  await resetSessionNamed(request, NAME);
});

/** Waits for the map of the tab in front and checks that no other view draws. */
async function isAlone(page: Page): Promise<void> {
  await expect(voxels(page)).toHaveAttribute("data-state", "shown", { timeout: 30_000 });
  await expect(voxels(page)).toHaveCount(1);
  await expect.poll(() => renderers(page).length).toBe(1);
}

test("the 3D map template draws only the tab in front", async ({ page }) => {
  await ingestAndOpen(page, NAME);
  await page
    .getByTestId("start-panel")
    .getByRole("button", { name: "Apply 3D map", exact: true })
    .click();

  // until there is a playhead, its map is the final one
  const box = await page.getByTestId("timeline-brush").boundingBox();
  if (!box) throw new Error("the timeline is not shown");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(voxels(page)).toHaveAttribute("data-time-ns", /^\d+$/, { timeout: 30_000 });
  await isAlone(page);

  const tab = (title: string) => page.locator(".dv-tab").filter({ hasText: title });
  await tab("Final 3D map").click();
  await expect(voxels(page)).toHaveAttribute("data-time-ns", "final", { timeout: 30_000 });
  await isAlone(page);

  await tab("3D map at the playhead").click();
  await expect(voxels(page)).toHaveAttribute("data-time-ns", /^\d+$/, { timeout: 30_000 });
  await isAlone(page);
});
