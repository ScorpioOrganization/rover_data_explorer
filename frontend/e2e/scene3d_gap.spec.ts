// The voxel history breaks (M6.13) on the session of the case voxels_gap: a sequence gap and,
// later, a new voxelizer session. The lane of the timeline is checked in every browser; the banner
// and the picture need the 3D view and are skipped, with the reason printed, without a WebGPU
// adapter.
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { newView, resetSessionNamed, sessionRowNamed } from "./helpers";

const NAME = "00000000000000000041_2026-11-29_10_00_00";

test.beforeEach(async ({ page, request }) => {
  await page.goto("/");
  await resetSessionNamed(request, NAME);
});

/**
 * Ingests through the API and opens the session. Not with the button of the picker: in Firefox its
 * row can stay at "Ingesting 0 %" after an ingest as short as this one.
 */
async function ingestAndOpen(page: Page, request: APIRequestContext): Promise<void> {
  const session = async () => {
    const list = (await (await request.get("/api/v1/sessions")).json()) as {
      key: string;
      name: string;
      status: { type: string };
    }[];
    return list.find((s) => s.name === NAME);
  };
  const key = (await session())?.key;
  if (!key) throw new Error(`no session ${NAME}`);
  await request.post(`/api/v1/sessions/${encodeURIComponent(key)}/ingest`);
  await expect.poll(async () => (await session())?.status.type).toBe("ingested");
  await page.goto("/");
  await sessionRowNamed(page, NAME).getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByTestId("empty-hint")).toContainText("No views yet");
}

/** The blocks of the voxel lane: true for time with a map, false for a hatched one. */
const spans = (page: Page, isValid: boolean) =>
  page.getByTestId("timeline-lane-voxels").locator(`[data-valid="${isValid}"]`);

/** Puts the playhead at the middle of a block of the lane. */
async function seekTo(page: Page, block: Locator): Promise<void> {
  const brush = await page.getByTestId("timeline-brush").boundingBox();
  const box = await block.boundingBox();
  if (!brush || !box) throw new Error("the timeline is not shown");
  await page.mouse.click(box.x + box.width / 2, brush.y + brush.height / 2);
}

test("the voxel lane hatches the breaks of the history", async ({ page, request }) => {
  await ingestAndOpen(page, request);
  await expect(spans(page, false)).toHaveCount(2);
  // the new voxel edge starts an interval of its own
  await expect(spans(page, true)).toHaveCount(4);
  await expect(spans(page, false).first().locator("title")).toHaveText(
    "No voxel map: messages of the voxel map are missing",
  );
  await expect(spans(page, false).first()).toHaveAttribute("fill", /^url\(#/);
  await expect(page.getByTestId("voxel-resolution")).toHaveCount(1);
});

test("the 3D view says that the map is incomplete and draws none", async ({ page, request }) => {
  const adapter = await page.evaluate(async () =>
    navigator.gpu ? (await navigator.gpu.requestAdapter()) !== null : false,
  );
  if (!adapter) console.log("skipped: no WebGPU adapter");
  test.skip(!adapter, "no WebGPU adapter");

  await ingestAndOpen(page, request);
  await newView(page);
  await page.getByRole("combobox", { name: "Mark" }).selectOption("3d");
  await expect(page.locator(".rde-scene3d")).toHaveAttribute("data-status", "ready", {
    timeout: 30_000,
  });
  await page.getByTestId("scene3d-surface").hover();
  await page.mouse.wheel(0, -1000);

  const voxels = page.getByTestId("scene3d-voxels");
  const banner = page.getByTestId("scene3d-incomplete");
  const picture = async () => {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "PNG image" }).click();
    return readFile(await (await download).path());
  };

  await seekTo(page, spans(page, true).first());
  await expect(voxels).toHaveAttribute("data-state", "shown");
  await expect(banner).toHaveCount(0);
  const map = await picture();

  await seekTo(page, spans(page, false).first());
  await expect(banner).toContainText("Voxel map incomplete here");
  await expect(banner).toContainText("messages of the voxel map are missing");
  await expect(voxels).toHaveAttribute("data-state", "invalid");
  const gap = await picture();
  expect(gap.equals(map)).toBe(false);

  // the other break leaves the same empty picture: nothing of a map stays
  await seekTo(page, spans(page, false).nth(1));
  await expect(banner).toContainText("the voxel mapper was restarted");
  expect((await picture()).equals(gap)).toBe(true);

  await banner.getByRole("button", { name: "Go to the nearest time with a map" }).click();
  await expect(banner).toHaveCount(0);
  await expect(voxels).toHaveAttribute("data-state", "shown");
});
