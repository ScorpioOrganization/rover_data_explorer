// Browser memory of the 3D view on the synthetic 5 h voxel history (`rde-fixtures voxels-5h`,
// docs/measurements.md "3D scene, 5 h synthetic"): the view scrubs to 20 times with the coarse map
// of the whole area and the full detail crop box, once alone and once in compare mode, and prints
// a JSON line with the resident memory of all browser processes. Needs RDE_E2E_5H
// (./docker/e2e.sh); the sum counts shared pages once per process, and with the software adapter
// the GPU buffers are part of it, so it is an upper bound.
import { readFile } from "node:fs/promises";
import { chromium, expect, test, type Browser, type CDPSession, type Page } from "@playwright/test";
import { newView, savedWorkspace } from "./helpers";

const NAME = "00000000000000000000_2026-11-29_10_00_00";
const LENGTH_S = 18_000;
const POSITIONS = 20;
const LIMIT_MIB = 1536;

async function loadAverage(): Promise<string> {
  return (await readFile("/proc/loadavg", "utf8")).split(" ").slice(0, 3).join(" ");
}

/** A field of /proc/<pid>/status in MiB, 0 for a process that is gone. */
async function statusMib(pid: number, name: string): Promise<number> {
  const text = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
  return Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text)?.[1] ?? 0) / 1024;
}

interface Memory {
  rssMib: number;
  /** The sum of the peaks of the processes: more than was in use at any one time. */
  hwmMib: number;
  byType: Record<string, number>;
}

/** The resident memory of every process of the browser. */
async function memory(cdp: CDPSession): Promise<Memory> {
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  const out: Memory = { rssMib: 0, hwmMib: 0, byType: {} };
  for (const { id, type } of processInfo) {
    const rss = await statusMib(id, "VmRSS");
    out.rssMib += rss;
    out.hwmMib += await statusMib(id, "VmHWM");
    out.byType[type] = Math.round((out.byType[type] ?? 0) + rss);
  }
  return out;
}

const voxels = (page: Page) => page.getByTestId("scene3d-voxels");

/** The key of the generated session; the sample session of the image has the same name. */
async function sessionKey(page: Page): Promise<string> {
  const list = (await (await page.request.get("/api/v1/sessions")).json()) as {
    key: string;
    name: string;
    is_sample: boolean;
  }[];
  const key = list.find((x) => x.name === NAME && !x.is_sample)?.key;
  if (!key) throw new Error(`no session ${NAME}`);
  return key;
}

/** The picker row of the generated session. */
const sessionRow = (page: Page, key: string) => page.locator(`tr[data-key="${key}"]`);

/** Ingests the session when the cache does not hold it, and opens it. */
async function openSession(page: Page): Promise<number> {
  await page.goto("/");
  const row = sessionRow(page, await sessionKey(page));
  const ingest = row.getByRole("button", { name: "Ingest", exact: true });
  await expect(row).toBeVisible();
  const start = Date.now();
  if (await ingest.isVisible()) await ingest.click();
  await expect(row).toContainText("Ingested", { timeout: 1_200_000 });
  const seconds = Math.round((Date.now() - start) / 1000);
  await row.getByRole("button", { name: "Open", exact: true }).click();
  return seconds;
}

async function ready(page: Page): Promise<void> {
  await expect(page.locator(".rde-scene3d")).toHaveAttribute("data-status", "ready", {
    timeout: 120_000,
  });
}

/** Saves a 3D view with the given compare mode and opens the session again. */
async function open3d(page: Page, compareFinal: boolean): Promise<void> {
  const request = page.request;
  const key = await sessionKey(page);
  const views = async () => (await savedWorkspace(request, key))?.views.length ?? 0;
  if ((await views()) === 0) {
    await newView(page);
    await page.getByRole("combobox", { name: "Mark" }).selectOption("3d");
    await ready(page);
  }
  await expect.poll(views).toBeGreaterThan(0);
  const saved = await savedWorkspace(request, key);
  const styled = (saved?.views ?? []) as { style: Record<string, unknown> }[];
  for (const v of styled) v.style = { ...v.style, compareFinal };
  const url = `/api/v1/sessions/${encodeURIComponent(key)}/workspaces/default`;
  expect((await request.put(url, { data: { ...saved, views: styled } })).ok()).toBeTruthy();
  await page.goto("/");
  await sessionRow(page, key).getByRole("button", { name: "Open", exact: true }).click();
  await ready(page);
}

/** Clicks the timeline at a time in seconds after the start. */
async function seek(page: Page, seconds: number): Promise<void> {
  const box = await page.getByTestId("timeline-brush").boundingBox();
  if (!box) throw new Error("the timeline is not shown");
  await page.mouse.click(box.x + (box.width * seconds) / LENGTH_S, box.y + box.height / 2);
}

async function launch(): Promise<Browser> {
  const { use } = test.info().project;
  return chromium.launch({ ...use.launchOptions, channel: use.channel });
}

for (const compareFinal of [false, true]) {
  const what = compareFinal ? "in compare mode" : "alone";
  test(`5 h of voxels stay below ${LIMIT_MIB} MiB, the map ${what}`, async () => {
    // here and not for the whole file: a skipped file prints nothing
    const why = "RDE_E2E_5H is not set to the generated 5 h session";
    if (!process.env.RDE_E2E_5H) console.log(`skipped: ${why}`);
    test.skip(!process.env.RDE_E2E_5H, why);
    test.setTimeout(3_600_000);
    const { use } = test.info().project;
    const browser = await launch();
    try {
      const context = await browser.newContext({
        baseURL: use.baseURL,
        viewport: use.viewport,
        timezoneId: use.timezoneId,
        locale: use.locale,
      });
      const page = await context.newPage();
      await page.goto("/");
      const adapter = await page.evaluate(async () => {
        const found = navigator.gpu ? await navigator.gpu.requestAdapter() : null;
        return found ? `${found.info.vendor} ${found.info.architecture}` : null;
      });
      if (adapter === null) console.log("skipped: no WebGPU adapter");
      test.skip(adapter === null, "no WebGPU adapter");

      const errors: string[] = [];
      page.on("console", (m) => {
        if (m.type() === "error" && !m.text().includes("409")) errors.push(m.text());
      });
      page.on("pageerror", (e) => errors.push(e.message));
      let pending = 0;
      let finals = 0;
      context.on("request", (r) => {
        if (!r.url().includes("/voxels/")) return;
        pending++;
        if (new URL(r.url()).searchParams.get("t") === "final") finals++;
      });
      const done = (r: { url(): string }) => void (r.url().includes("/voxels/") && pending--);
      context.on("requestfinished", done);
      context.on("requestfailed", done);

      const loadBefore = await loadAverage();
      const ingestS = await openSession(page);
      await open3d(page, compareFinal);
      const cdp = await browser.newBrowserCDPSession();

      let max: Memory = { rssMib: 0, hwmMib: 0, byType: {} };
      let last = max;
      const shownMs: number[] = [];
      let before = "";
      for (let i = 0; i < POSITIONS; i++) {
        // from both ends in turn, so most steps are far ones
        const step = i % 2 === 0 ? i / 2 : POSITIONS - 1 - (i - 1) / 2;
        const start = Date.now();
        await seek(page, ((step + 0.5) * LENGTH_S) / POSITIONS);
        const time = () => voxels(page).getAttribute("data-time-ns");
        await expect
          .poll(
            async () => {
              const state = await voxels(page).getAttribute("data-state");
              const current = await voxels(page).getAttribute("data-current");
              const at = await time();
              return state === "shown" && current === "true" && at !== "final" && at !== before;
            },
            { timeout: 300_000, intervals: [100, 250, 500] },
          )
          .toBe(true);
        shownMs.push(Date.now() - start);
        before = (await time()) ?? "";
        await expect.poll(() => pending, { timeout: 300_000 }).toBe(0);
        // the answers are tesselated and uploaded a moment after they are here
        await page.waitForTimeout(2000);
        await expect(voxels(page)).toHaveAttribute("data-detail", "true");
        last = await memory(cdp);
        if (last.rssMib > max.rssMib) max = last;
        console.log(
          `position ${i + 1}: rss ${Math.round(last.rssMib)} MiB, shown after ${shownMs.at(-1)} ms`,
        );
      }
      if (compareFinal) {
        expect(finals).toBeGreaterThan(0);
        await expect(page.getByText("Compare mode is off")).toHaveCount(0);
      }

      const lod = await voxels(page).getAttribute("data-lod");
      const session = await context.newCDPSession(page);
      const heap = await session.send("Runtime.getHeapUsage");
      shownMs.sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          test: "scene3d_memory_5h",
          compare_final: compareFinal,
          adapter,
          rss_total_mib: Math.round(max.rssMib),
          rss_last_mib: Math.round(last.rssMib),
          sum_of_process_peaks_mib: Math.round(max.hwmMib),
          rss_by_type_mib: max.byType,
          js_heap_used_mib: Math.round(heap.usedSize / 2 ** 20),
          positions: POSITIONS,
          coarse_lod: Number(lod),
          shown_ms_median: shownMs[Math.floor(shownMs.length / 2)],
          shown_ms_max: shownMs.at(-1),
          ingest_wait_s: ingestS,
          load: `${loadBefore} -> ${await loadAverage()}`,
        }),
      );
      expect(errors).toEqual([]);
      expect(max.rssMib).toBeLessThan(LIMIT_MIB);
    } finally {
      await browser.close();
    }
  });
}
