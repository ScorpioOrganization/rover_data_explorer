// The path and the markers of the 3D view (M6.11) in the real renderer, on the session of the case
// rover_scene: robot_pose at x = 1, 2, 3 (y = 2, z = 0.5), and a goal at (4, 2, 0.5) and a planned
// path from 2 s on. Skipped, with the reason printed, without a WebGPU adapter.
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

const overlays = (page: Page) => page.getByTestId("scene3d-overlays");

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
 * Saves a 3D view without the robot over the saved view of the session and opens it. The mark 3D is
 * offered for sessions with a voxel map only, so a view of another kind is turned into one.
 */
async function open3d(
  page: Page,
  request: APIRequestContext,
  style: Record<string, unknown>,
  color: string | null,
): Promise<void> {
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
  for (const v of views) {
    const encodings = v.encodings as Record<string, unknown>;
    Object.assign(v, {
      kind: "scene3d",
      align: null,
      style: { showRobot: false, ...style },
      encodings: { ...encodings, x: null, y: [], color: color ? { field: color } : null },
    });
  }
  const url = `/api/v1/sessions/${encodeURIComponent(key)}/workspaces/default`;
  expect((await request.put(url, { data: { ...saved, views } })).ok()).toBeTruthy();
  await page.goto("/");
  await sessionRowNamed(page, NAME).getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator(".rde-scene3d")).toHaveAttribute("data-status", "ready", {
    timeout: 30_000,
  });
  await expect(overlays(page)).toHaveAttribute("data-loading", "false");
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

/** Exports the view and returns the PNG as base64. */
async function picture(page: Page, name: string): Promise<string> {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "PNG image" }).click();
  const path = await (await download).path();
  await test.info().attach(`${name}.png`, { path, contentType: "image/png" });
  return (await readFile(path)).toString("base64");
}

/**
 * How many pixels of `b` are not those of `a`, in the whole picture and within 4 pixels of each of
 * the given points of the renderer's world.
 */
async function changed(page: Page, a: string, b: string, points: number[][]) {
  const size = await page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    return [image.width, image.height] as const;
  }, a);
  const at = points.map((p) => project(p, ...size));
  return page.evaluate(
    async ({ pngs, at }) => {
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
      let count = 0;
      const near = at.map(() => 0);
      for (let i = 0; i < u.length; i++) {
        if (u[i] === v[i]) continue;
        count++;
        const [x, y] = [i % p.width, Math.floor(i / p.width)];
        at.forEach(([px, py], n) => {
          if (Math.hypot(x - px, y - py) <= 4) near[n] = (near[n] ?? 0) + 1;
        });
      }
      return { count, near };
    },
    { pngs: [a, b], at },
  );
}

test("the path and the markers are drawn and hidden", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("console", (m) => void (m.type() === "error" && errors.push(m.text())));
  page.on("pageerror", (e) => errors.push(e.message));
  await ingestAndOpen(page, NAME);
  await newView(page);
  await open3d(
    page,
    request,
    { showPath: false, showMarkers: false },
    "robot_pose.pose.position.x",
  );
  const empty = await picture(page, "empty");

  // the whole driven path, without a playhead; ROS (x, y, z) is (x, z, -y) in the renderer
  await open3d(page, request, {}, "robot_pose.pose.position.x");
  await expect(overlays(page)).toHaveAttribute("data-path", "3");
  await expect(overlays(page)).toHaveAttribute("data-goals", "0");
  const driven = await picture(page, "driven");
  const onPath = [
    [1.5, 0.5, -2],
    [2.5, 0.5, -2],
  ];
  for (const n of (await changed(page, empty, driven, onPath)).near) expect(n).toBeGreaterThan(0);

  // at 2.5 s the goal and the planned path are there
  await seek(page, 2.5);
  await expect(overlays(page)).toHaveAttribute("data-goals", "1");
  await expect(overlays(page)).toHaveAttribute("data-paths", "1");
  const marked = await picture(page, "marked");
  // the arrow of the goal, whose centre is 0.2 m above it, and the middle point of the planned path
  // (2, 2.5, 0)
  const onMarks = [
    [4, 0.7, -2],
    [2, 0, -2.5],
  ];
  for (const n of (await changed(page, driven, marked, onMarks)).near) expect(n).toBeGreaterThan(0);

  // before the goal was sent it is gone again, the driven path stays
  await seek(page, 1.2);
  await expect(overlays(page)).toHaveAttribute("data-goals", "0");
  await expect(overlays(page)).toHaveAttribute("data-paths", "0");
  expect((await changed(page, driven, await picture(page, "before"), [])).count).toBe(0);

  await expect(page.getByText("path and markers are not all shown")).toHaveCount(0);
  expect(errors).toEqual([]);
});
