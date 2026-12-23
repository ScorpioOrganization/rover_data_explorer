// The robot of the 3D view (M6.10) in the real renderer, on the session of the case rover_scene:
// robot_pose at (1, 2, 0.5), (2, 2, 0.5) and (3, 2, 0.5) 1, 2 and 3 s after the start of the 3 s
// long session. Skipped, with the reason printed, without a WebGPU adapter.
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { DEFAULT_CAMERA } from "../src/scene3d/camera";
import {
  ingestAndOpen,
  newView,
  resetSessionNamed,
  savedWorkspace,
  sessionRowNamed,
} from "./helpers";

const NAME = "00000000000000000043_2026-11-29_10_00_00";
const LENGTH_S = 3;
/** The vertical field of view of the orbit camera of r3v-renderer. */
const FOV = Math.PI / 4;

const robot = (page: Page) => page.getByTestId("scene3d-robot");

test.beforeEach(async ({ page, request }) => {
  await page.goto("/");
  const adapter = await page.evaluate(async () =>
    navigator.gpu ? (await navigator.gpu.requestAdapter()) !== null : false,
  );
  if (!adapter) console.log("skipped: no WebGPU adapter");
  test.skip(!adapter, "no WebGPU adapter");
  await resetSessionNamed(request, NAME);
});

/**
 * Opens the session with a 3D view. The mark 3D is offered for sessions with a voxel map only, so
 * the saved view of another kind is turned into one.
 */
async function open3d(page: Page, request: APIRequestContext): Promise<void> {
  await ingestAndOpen(page, NAME);
  await newView(page);
  const list = (await (await request.get("/api/v1/sessions")).json()) as {
    key: string;
    name: string;
  }[];
  const key = list.find((x) => x.name === NAME)?.key;
  if (!key) throw new Error(`no session ${NAME}`);
  // the page saves a moment after the edit
  await expect
    .poll(async () => (await savedWorkspace(request, key))?.views.length ?? 0)
    .toBeGreaterThan(0);
  const saved = await savedWorkspace(request, key);
  const views = (saved?.views ?? []) as Record<string, unknown>[];
  for (const v of views) Object.assign(v, { kind: "scene3d", align: null, style: {} });
  const url = `/api/v1/sessions/${encodeURIComponent(key)}/workspaces/default`;
  expect((await request.put(url, { data: { ...saved, views } })).ok()).toBeTruthy();
  await page.goto("/");
  await sessionRowNamed(page, NAME).getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator(".rde-scene3d")).toHaveAttribute("data-status", "ready", {
    timeout: 30_000,
  });
}

/** Clicks the timeline at a time in seconds after the start. */
async function seek(page: Page, seconds: number): Promise<void> {
  const box = await page.getByTestId("timeline-brush").boundingBox();
  if (!box) throw new Error("the timeline is not shown");
  await page.mouse.click(box.x + (box.width * seconds) / LENGTH_S, box.y + box.height / 2);
}

/** Where a point of the renderer's world is in a picture of the default camera. */
function project([x, y, z]: number[], width: number, height: number): [number, number] {
  const { target, distance, yawDeg, pitchDeg } = DEFAULT_CAMERA;
  const [yaw, pitch] = [(yawDeg * Math.PI) / 180, (pitchDeg * Math.PI) / 180];
  // from the target to the eye
  const back = [
    Math.sin(yaw) * Math.cos(pitch),
    Math.sin(pitch),
    Math.cos(yaw) * Math.cos(pitch),
  ] as const;
  const right = [Math.cos(yaw), 0, -Math.sin(yaw)] as const;
  const up = [
    -Math.sin(yaw) * Math.sin(pitch),
    Math.cos(pitch),
    -Math.cos(yaw) * Math.sin(pitch),
  ] as const;
  const from = [x, y, z].map((v, i) => (v ?? 0) - (target[i] ?? 0));
  const along = (axis: readonly number[]) => from.reduce((n, v, i) => n + v * (axis[i] ?? 0), 0);
  const scale = height / 2 / Math.tan(FOV / 2) / (distance - along(back));
  return [width / 2 + along(right) * scale, height / 2 - along(up) * scale];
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
  await test.info().attach(`${name}.png`, { path, contentType: "image/png" });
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

test("the robot is drawn at the pose of the playhead", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("console", (m) => void (m.type() === "error" && errors.push(m.text())));
  page.on("pageerror", (e) => errors.push(e.message));
  await open3d(page, request);
  // no playhead yet: no robot, as on Map 2D
  await expect(robot(page)).toHaveAttribute("data-state", "hidden");
  const empty = await picture(page, "empty");

  // between the second and the third pose: ROS (2, 2, 0.5) is (2, 0.5, -2) in the renderer
  await seek(page, 2.2);
  await expect(robot(page)).toHaveAttribute("data-state", "shown");
  await expect
    .poll(async () =>
      (await robot(page).getAttribute("data-position"))
        ?.split(",")
        .map((v) => Math.round(Number(v) * 100) / 100),
    )
    .toEqual([2, 0.5, -2]);
  const second = await difference(page, empty, await picture(page, "second"));
  expect(second.count).toBeGreaterThan(500);
  // the middle of the body is a bit above base_footprint; the robot is about a metre long
  const [x, y] = project([2, 0.8, -2], second.width, second.height);
  const metre = second.height / 2 / Math.tan(FOV / 2) / DEFAULT_CAMERA.distance;
  expect(Math.abs(second.x - x)).toBeLessThan(metre / 2);
  expect(Math.abs(second.y - y)).toBeLessThan(metre / 2);

  // at the first pose the robot is 1 m back along ROS x
  await seek(page, 1.2);
  await expect(robot(page)).toHaveAttribute("data-position", /^1\.0*\d?,/);
  const first = await difference(page, empty, await picture(page, "first"));
  const [x1, y1] = project([1, 0.8, -2], first.width, first.height);
  expect(Math.abs(first.x - x1)).toBeLessThan(metre / 2);
  expect(Math.abs(first.y - y1)).toBeLessThan(metre / 2);
  expect(errors).toEqual([]);
});
