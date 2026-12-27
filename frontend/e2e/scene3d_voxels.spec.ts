// The voxel map of the 3D view (M6.9) in the real renderer, on the session of the case
// voxels_basic: a FULL one second after its start, a DELTA every second and a second FULL in its
// last record, 22 s in. Skipped, with the reason printed, without a WebGPU adapter.
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page, type Request } from "@playwright/test";
import {
  ingestAndOpen,
  newView,
  resetSessionNamed,
  savedWorkspace,
  sessionRowNamed,
} from "./helpers";

const NAME = "00000000000000000040_2026-11-29_10_00_00";
const LENGTH_S = 22;

const voxels = (page: Page) => page.getByTestId("scene3d-voxels");

test.beforeEach(async ({ page, request }) => {
  await page.goto("/");
  const adapter = await page.evaluate(async () =>
    navigator.gpu ? (await navigator.gpu.requestAdapter()) !== null : false,
  );
  if (!adapter) console.log("skipped: no WebGPU adapter");
  test.skip(!adapter, "no WebGPU adapter");
  await resetSessionNamed(request, NAME);
});

/** Errors of the page and of its workers; a 409 for a time without a map is an answer, not one. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("409")) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

/** Requests of the voxel endpoints from now on, also those of the worker. */
function collectRequests(page: Page): (kind: "state" | "deltas") => URL[] {
  const urls: URL[] = [];
  page.context().on("request", (r: Request) => {
    if (r.url().includes("/voxels/")) urls.push(new URL(r.url()));
  });
  return (kind) => urls.filter((u) => u.pathname.endsWith(`/${kind}`));
}

/** Opens the session with a new 3D view, close enough to see the small map. */
async function open3d(page: Page): Promise<void> {
  await ingestAndOpen(page, NAME);
  await newView(page);
  await page.getByRole("combobox", { name: "Mark" }).selectOption("3d");
  await zoomIn(page);
}

async function zoomIn(page: Page): Promise<void> {
  await expect(page.locator(".rde-scene3d")).toHaveAttribute("data-status", "ready", {
    timeout: 30_000,
  });
  await page.getByTestId("scene3d-surface").hover();
  await page.mouse.wheel(0, -1000);
}

/** Changes the style of the saved 3D view and loads the page again. */
async function restyle(
  page: Page,
  request: APIRequestContext,
  style: Record<string, unknown>,
): Promise<void> {
  const list = (await (await request.get("/api/v1/sessions")).json()) as {
    key: string;
    name: string;
  }[];
  const key = list.find((x) => x.name === NAME)?.key;
  if (!key) throw new Error(`no session ${NAME}`);
  // the page saves a moment after the edit: leaving it before that loses the view
  const isSaved = async () => ((await savedWorkspace(request, key))?.views.length ?? 0) > 0;
  await expect.poll(isSaved).toBe(true);
  const saved = await savedWorkspace(request, key);
  const views = (saved?.views ?? []) as { style: Record<string, unknown> }[];
  for (const v of views) v.style = { ...v.style, ...style };
  const url = `/api/v1/sessions/${encodeURIComponent(key)}/workspaces/default`;
  expect((await request.put(url, { data: { ...saved, views } })).ok()).toBeTruthy();
  await page.goto("/");
  const row = sessionRowNamed(page, NAME);
  await row.getByRole("button", { name: "Open", exact: true }).click();
  await zoomIn(page);
}

/** Clicks the timeline at a time in seconds after the start. */
async function seek(page: Page, seconds: number): Promise<void> {
  const box = await page.getByTestId("timeline-brush").boundingBox();
  if (!box) throw new Error("the timeline is not shown");
  await page.mouse.click(box.x + (box.width * seconds) / LENGTH_S, box.y + box.height / 2);
}

/** Waits until the asked map, of another time than `before`, is shown; returns its time. */
async function shownAfter(page: Page, before: string | null): Promise<string> {
  await expect(voxels(page)).toHaveAttribute("data-state", "shown");
  const time = () => voxels(page).getAttribute("data-time-ns");
  await expect.poll(time).not.toBe(before);
  await expect(voxels(page)).toHaveAttribute("data-current", "true");
  return (await time()) ?? "";
}

/** The exported picture as RGBA pixels, kept in the page under `name`. */
async function exportAs(page: Page, name: string): Promise<void> {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "PNG image" }).click();
  const path = await (await download).path();
  await test.info().attach(`${name}.png`, { path, contentType: "image/png" });
  const data = (await readFile(path)).toString("base64");
  await page.evaluate(
    async ([key, png]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      const store = window as unknown as { pictures?: Record<string, Uint32Array> };
      (store.pictures ??= {})[key as string] = new Uint32Array(pixels.buffer);
    },
    [name, data],
  );
}

/** The pixels of an exported picture. */
function picture(page: Page, name: string): Promise<number[]> {
  return page.evaluate((key) => {
    const { pictures } = window as unknown as { pictures: Record<string, Uint32Array> };
    return Array.from(pictures[key] ?? []);
  }, name);
}

/** Pixels that differ between two exported pictures. */
function difference(page: Page, a: string, b: string): Promise<number> {
  return page.evaluate(
    ([x, y]) => {
      const store = window as unknown as { pictures: Record<string, Uint32Array> };
      const [p, q] = [store.pictures[x as string], store.pictures[y as string]];
      if (!p || !q || p.length !== q.length) return -1;
      return p.reduce((n, v, i) => n + Number(v !== q[i]), 0);
    },
    [a, b],
  );
}

/** Plays for `ms` and waits until the map has caught up with the resting playhead. */
async function play(page: Page, ms: number): Promise<void> {
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(ms);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  let last = "";
  await expect
    .poll(
      async () => {
        const now = (await voxels(page).getAttribute("data-time-ns")) ?? "";
        const isCurrent = (await voxels(page).getAttribute("data-current")) === "true";
        const isResting = isCurrent && now !== "" && now === last;
        last = now;
        return isResting;
      },
      { intervals: [700] },
    )
    .toBe(true);
}

/** Fetches the map of the same time again as a whole: a step of the playhead forward and back. */
async function refetch(page: Page): Promise<void> {
  const at = await voxels(page).getAttribute("data-time-ns");
  await page.keyboard.press("ArrowRight");
  const next = await shownAfter(page, at);
  await page.keyboard.press("ArrowLeft");
  await shownAfter(page, next);
}

test("scrubbing over the first FULL changes the picture", async ({ page }) => {
  const errors = collectErrors(page);
  await open3d(page);
  await seek(page, 0.4);
  await expect(voxels(page)).toHaveAttribute("data-state", "invalid");
  await expect(voxels(page)).toContainText("Voxel map incomplete here");
  await exportAs(page, "before");
  await seek(page, 10);
  await shownAfter(page, null);
  await expect(voxels(page)).toHaveText("");
  await exportAs(page, "after");
  expect(await difference(page, "before", "after")).toBeGreaterThan(1000);

  // the end of the session is the last voxel message; its time is not exact as a number
  await seek(page, LENGTH_S);
  await expect(voxels(page)).toHaveAttribute("data-state", "shown");
  // back before the first FULL nothing of the map stays
  await seek(page, 0.4);
  await expect(voxels(page)).toHaveAttribute("data-state", "invalid");
  await exportAs(page, "again");
  expect(await difference(page, "before", "again")).toBe(0);
  expect(errors).toEqual([]);
});

test("a map that takes a while is not taken for the asked one", async ({ page }) => {
  const errors = collectErrors(page);
  await open3d(page);
  await seek(page, 4.5);
  const first = await shownAfter(page, "final");
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.context().route("**/voxels/*/state?*", async (route) => {
    await held;
    await route.continue();
  });
  await seek(page, 12.5);
  await expect(voxels(page)).toHaveAttribute("data-current", "false");
  await expect(voxels(page)).toHaveAttribute("data-time-ns", first);
  await expect(voxels(page)).toContainText("The picture shows the map of");
  release();
  await shownAfter(page, first);
  await expect(voxels(page)).toHaveText("");
  expect(errors).toEqual([]);
});

test("playing asks for deltas, and they give the map a state gives", async ({ page }) => {
  const errors = collectErrors(page);
  await open3d(page);
  await seek(page, 4.5);
  await shownAfter(page, null);
  await exportAs(page, "start");
  const asked = collectRequests(page);
  await play(page, 5000);
  expect(asked("deltas").length).toBeGreaterThan(5);
  expect(asked("state").length).toBeLessThanOrEqual(1);
  await exportAs(page, "deltas");
  expect(await difference(page, "start", "deltas")).toBeGreaterThan(0);

  const before = asked("state").length;
  await refetch(page);
  expect(asked("state").length).toBeGreaterThan(before);
  await exportAs(page, "state");
  expect(await difference(page, "deltas", "state")).toBe(0);
  expect(errors).toEqual([]);
});

test("a crop box at full detail follows the deltas too", async ({ page, request }) => {
  const errors = collectErrors(page);
  // the fixture is small: say that only the coarser levels fit the budget
  await page.context().route("**/voxels/*/info", async (route) => {
    const response = await route.fetch();
    const info = (await response.json()) as { voxels_per_level: number[] };
    info.voxels_per_level[0] = 1e9;
    await route.fulfill({ response, json: info });
  });
  await open3d(page);
  await seek(page, 4.5);
  await shownAfter(page, null);
  // downsampled until the view asks for the box
  await expect(voxels(page)).toHaveAttribute("data-lod", "1");
  await expect(voxels(page)).toHaveAttribute("data-detail", "false");
  await restyle(page, request, { voxelDetail: "near" });
  await seek(page, 4.5);
  await shownAfter(page, "final");
  await expect(voxels(page)).toHaveAttribute("data-detail", "true");
  await restyle(page, request, { cropEdgeM: 1 });
  await seek(page, 4.5);
  await shownAfter(page, "final");
  await expect(voxels(page)).toHaveAttribute("data-lod", "1");
  await exportAs(page, "start");
  const asked = collectRequests(page);
  await play(page, 4000);
  expect(new Set(asked("deltas").map((u) => u.searchParams.get("lod")))).toEqual(
    new Set(["0", "1"]),
  );
  await exportAs(page, "deltas");
  expect(await difference(page, "start", "deltas")).toBeGreaterThan(0);
  await refetch(page);
  await exportAs(page, "state");
  expect(await difference(page, "deltas", "state")).toBe(0);
  expect(errors).toEqual([]);
});

test("time first seen colours the same voxels by their age", async ({ page, request }) => {
  const errors = collectErrors(page);
  await open3d(page);
  // no playhead yet: the final map
  await expect(voxels(page)).toHaveAttribute("data-time-ns", "final");
  // at full detail: the outlines below are compared pixel by pixel, which larger voxels do not keep
  await restyle(page, request, { colorMode: "height", voxelDetail: "full" });
  await seek(page, 15.5);
  await shownAfter(page, "final");
  await exportAs(page, "height");

  // the page loads again below, so the picture has to leave it
  const height = await picture(page, "height");
  // the playhead is saved too: the page may draw the map of this time as soon as it is open
  const asked = collectRequests(page);
  await restyle(page, request, { colorMode: "time" });
  await seek(page, 15.5);
  await shownAfter(page, "final");
  const seen = asked("state").filter((u) => u.searchParams.has("seen_from"));
  expect(seen.length).toBeGreaterThan(2);
  await exportAs(page, "time");
  const time = await picture(page, "time");

  const background = height[0];
  const outline = (p: number[]) => p.map((v) => v !== background);
  expect(height.length).toBe(time.length);
  const [a, b] = [outline(height), outline(time)];
  expect(a.filter(Boolean).length).toBeGreaterThan(1000);
  // each colour has a mesh of its own, so single pixels on the seams of large faces differ; a
  // voxel covers about 50 pixels
  expect(a.filter((v, i) => v !== b[i]).length).toBeLessThan(30);
  // the background, and a tint for each of the four stretches that began (`timeBuckets`), shaded by
  // the three sides in view
  expect(new Set(time).size).toBeGreaterThan(1 + 3 * 3);
  expect(errors).toEqual([]);
});

test("a click on a voxel shows its details, a drag does not", async ({ page }) => {
  const errors = collectErrors(page);
  await open3d(page);
  await seek(page, 10);
  await shownAfter(page, "final");
  const surface = page.getByTestId("scene3d-surface");
  const box = await surface.boundingBox();
  if (!box) throw new Error("the scene is not shown");
  const tooltip = page.getByTestId("scene3d-pick");

  // the map is small: the middle of the picture and the points around it are tried
  const offsets = [0, -0.05, 0.05, -0.1, 0.1, -0.2, 0.2];
  const points = offsets.flatMap((dx) =>
    offsets.map((dy) => [box.x + box.width * (0.5 + dx), box.y + box.height * (0.5 + dy)]),
  );
  let found: number[] | undefined;
  for (const [x, y] of points) {
    await page.mouse.click(x!, y!);
    const isOpen = await tooltip.waitFor({ timeout: 500 }).then(
      () => true,
      () => false,
    );
    if (isOpen) {
      found = [x!, y!];
      break;
    }
  }
  expect(found).toBeDefined();
  await expect(tooltip).toContainText(/Position x -?\d+\.\d\d, y -?\d+\.\d\d, z -?\d+\.\d\d m/);
  await expect(tooltip).toContainText("First seen ");
  await expect(tooltip).toContainText("Voxel edge 0.08 m");
  await expect(tooltip).toContainText("Map of ");
  await test.info().attach("tooltip.png", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  // the drag turns the camera and takes the tooltip with it
  const [x, y] = found!;
  await page.mouse.move(x!, y!);
  await page.mouse.down();
  await page.mouse.move(x! + 60, y!, { steps: 4 });
  await page.mouse.up();
  await expect(tooltip).toHaveCount(0);

  // the keyboard picks in the middle, and closing gives the focus back
  await surface.focus();
  await page.keyboard.press("Enter");
  await expect(tooltip).toContainText("First seen ");
  await tooltip.getByRole("button", { name: "Close" }).click();
  await expect(surface).toBeFocused();
  // a map that plays on takes the tooltip of the older one with it, also after the pause
  await page.keyboard.press("Enter");
  await expect(tooltip).toBeVisible();
  await play(page, 2000);
  await expect(tooltip).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("compare mode draws the final map over the map of the playhead", async ({ page }) => {
  const errors = collectErrors(page);
  const states = collectRequests(page);
  await open3d(page);
  await seek(page, 3);
  // not the final map that is on screen before the seek takes effect
  await shownAfter(page, "final");
  await exportAs(page, "alone");
  const compare = page.getByRole("switch", { name: "Compare with end of session" });
  // before the seek there was no playhead, so the map itself was the final one
  const finals = () => states("state").filter((u) => u.searchParams.get("t") === "final");
  const before = finals().length;
  await compare.click();
  await expect.poll(() => finals().length).toBe(before + 1);
  // the answer is drawn a moment after the request
  await expect
    .poll(async () => {
      await exportAs(page, "compared");
      return difference(page, "alone", "compared");
    })
    .toBeGreaterThan(100);
  await expect(page.getByText("Compare mode is off")).toHaveCount(0);
  await compare.click();
  await expect
    .poll(async () => {
      await exportAs(page, "off");
      return difference(page, "alone", "off");
    })
    .toBe(0);
  expect(finals()).toHaveLength(before + 1);
  expect(errors).toEqual([]);
});
