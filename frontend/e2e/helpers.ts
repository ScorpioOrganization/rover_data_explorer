// Helpers of the end to end tests: the fixture's numbers, views, drag and drop of fields, the
// timeline and the saved workspace.
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { FIELD_MIME } from "../src/datatree/drag";

/** The session of fixtures/generated/drive_short_v3 (cases/drive_short_v3.rs), of the v0.1 specs. */
export const SESSION_NAME = "00000000000000000001_2026-11-29_11_00_00";
/** Length of the session in seconds (first to last record). */
export const SESSION_S = 600;

/**
 * The scorpio_interfaces definitions are a local copy (docs/schemas.md). Without them the state
 * of the autonomy manager is a plain number, not a name.
 */
export const HAS_DEFINITIONS = existsSync(
  join(process.cwd(), "../schemas/msgs/scorpio_interfaces/msg"),
);

/** The session row of the picker. */
export function sessionRow(page: Page): Locator {
  return sessionRowNamed(page, SESSION_NAME);
}

/** The picker row of the session `name`. */
export function sessionRowNamed(page: Page, name: string): Locator {
  return page.locator("tr[data-key]").filter({ hasText: name });
}

/** Opens the picker, ingests the session `name` and opens it. */
export async function ingestAndOpen(page: Page, name: string): Promise<void> {
  await page.goto("/");
  const row = sessionRowNamed(page, name);
  await row.getByRole("button", { name: "Ingest", exact: true }).click();
  await expect(row).toContainText("Ingested", { timeout: 30_000 });
  await row.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByTestId("empty-hint")).toContainText("No views yet");
}

/** The key of the session, from the picker row (the picker must be shown). */
export async function sessionKey(page: Page): Promise<string> {
  const key = await sessionRow(page).getAttribute("data-key");
  if (!key) throw new Error("the session row has no key");
  return key;
}

/**
 * Removes the cache (and the saved workspaces) of the e2e session, so every browser starts from
 * "not ingested". A session that is not ingested answers 204 as well.
 */
export async function resetSession(request: APIRequestContext): Promise<void> {
  await resetSessionNamed(request, SESSION_NAME);
}

/** {@link resetSession} for the session `name`. */
export async function resetSessionNamed(request: APIRequestContext, name: string): Promise<void> {
  const list = await request.get("/api/v1/sessions");
  expect(list.ok()).toBeTruthy();
  const sessions = (await list.json()) as { key: string; name: string }[];
  const s = sessions.find((x) => x.name === name);
  if (!s) throw new Error(`no session ${name} in the data folder`);
  const res = await request.delete(`/api/v1/sessions/${encodeURIComponent(s.key)}/cache`);
  expect([204, 404]).toContain(res.status());
}

/** The bodies of every view in the docking area (they carry data-kind and the row counts). */
export function viewBodies(page: Page): Locator {
  return page.locator('[data-testid^="view-"][data-kind]');
}

/** The frame (header and body) of the view whose body has `kind`. */
export function viewFrame(page: Page, kind: string): Locator {
  return page.getByTestId("frame").filter({ has: page.locator(`[data-kind="${kind}"]`) });
}

/** Ids of the views in the docking area from left to right (then top to bottom). */
export async function viewOrder(page: Page): Promise<string[]> {
  return viewBodies(page).evaluateAll((els) =>
    els
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .sort((a, b) => a.r.left - b.r.left || a.r.top - b.r.top)
      .map(({ el }) => `${el.getAttribute("data-kind")}`),
  );
}

/** The page boxes of the views (kind, left, top, width, height in CSS px), left to right. */
export async function viewBoxes(page: Page): Promise<string[]> {
  return viewBodies(page).evaluateAll((els) =>
    els
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .sort((a, b) => a.r.left - b.r.left || a.r.top - b.r.top)
      .map(({ el, r }) => {
        const px = [r.left, r.top, r.width, r.height].map((v) => Math.round(v));
        return `${el.getAttribute("data-kind")} ${px.join(" ")}`;
      }),
  );
}

/** True when two viewBoxes results have the same kinds and every number within `tolPx`. */
export function sameBoxes(a: string[], b: string[], tolPx: number): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const [ka, ...na] = x.split(" ");
    const [kb, ...nb] = (b[i] ?? "").split(" ");
    return ka === kb && na.every((v, j) => Math.abs(Number(v) - Number(nb[j])) <= tolPx);
  });
}

/** A number attribute of a locator, or null while it is missing. */
export async function numberAttr(l: Locator, name: string): Promise<number | null> {
  const v = await l.getAttribute(name);
  return v === null ? null : Number(v);
}

/** Opens the header's "New view" (main part of the split button). */
export async function newView(page: Page): Promise<void> {
  await page
    .getByTestId("app-header")
    .getByRole("button", { name: "New view", exact: true })
    .click();
}

/** The data tree row of a field ("vesc1_current.data"); the tree must show it (search). */
export function treeField(page: Page, field: string): Locator {
  return page.locator(`[role="treeitem"][data-field="${field}"]`);
}

/** Filters the data tree through Ctrl+K and the search box. */
export async function searchTree(page: Page, text: string): Promise<void> {
  await page.getByRole("tree", { name: "Data" }).click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+K");
  const search = page.getByRole("searchbox", { name: "Search topics and fields" });
  await expect(search).toBeFocused();
  await search.fill(text);
}

/** How the drops of this test were done, per browser: "real" pointer drags or "synthetic" events. */
const dragMethods = new Set<string>();

/**
 * Drops the data tree field `field` on `target`. A real pointer drag (locator.dragTo) first; when
 * `done` does not turn true after it, the HTML5 drag events are dispatched with a DataTransfer
 * that carries FIELD_MIME, the payload the tree sets on dragstart. The method used is noted as
 * an annotation of the test ("drag").
 */
export async function dropField(
  page: Page,
  field: string,
  target: Locator,
  done: () => Promise<boolean>,
): Promise<"real" | "synthetic"> {
  const source = treeField(page, field);
  await expect(source).toBeVisible();
  await source.dragTo(target);
  let method: "real" | "synthetic" = "real";
  if (!(await waitFor(done, 2_000))) {
    method = "synthetic";
    await target.evaluate(
      (el, data) => {
        const dt = new DataTransfer();
        dt.setData(data.mime, JSON.stringify({ field: data.field }));
        dt.effectAllowed = "copy";
        const fire = (type: string) =>
          el.dispatchEvent(
            new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }),
          );
        fire("dragenter");
        fire("dragover");
        fire("drop");
      },
      { mime: FIELD_MIME, field },
    );
    expect(await waitFor(done, 5_000), `drop of ${field}`).toBe(true);
  }
  const info = test.info();
  const note = `${info.project.name}: ${method}`;
  if (!dragMethods.has(`${note} ${field}`)) {
    dragMethods.add(`${note} ${field}`);
    info.annotations.push({ type: "drag", description: `${note} (${field})` });
    console.log(`drag: ${note} (${field})`);
  }
  return method;
}

/** Polls `check` until it is true or `ms` passed; true when it turned true. */
export async function waitFor(check: () => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Screen x of `seconds` after the session start on the timeline's axis row, and its middle y. */
export async function timelinePoint(
  page: Page,
  seconds: number,
): Promise<{ x: number; y: number }> {
  const box = await page.getByTestId("timeline-brush").boundingBox();
  if (!box) throw new Error("the timeline is not shown");
  return { x: box.x + (box.width * seconds) / SESSION_S, y: box.y + box.height / 2 };
}

/** The parts of a saved workspace the steps look at. */
export interface SavedWorkspace {
  views: unknown[];
  conditions: unknown[];
  layout: unknown;
  window: { t0_ns: number; t1_ns: number } | null;
}

/** A saved workspace as the server has it (GET .../workspaces/default), or null. */
export async function savedWorkspace(
  request: APIRequestContext,
  key: string,
): Promise<SavedWorkspace | null> {
  const res = await request.get(`/api/v1/sessions/${encodeURIComponent(key)}/workspaces/default`);
  if (res.status() === 204) return null;
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as SavedWorkspace;
}

/** "10:02:00.123" (clock text of the UI) as seconds since midnight. */
export function clockSeconds(text: string): number {
  const m = /(\d\d):(\d\d):(\d\d)(?:\.(\d+))?/.exec(text);
  if (!m) throw new Error(`not a clock time: ${text}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4] ?? "0"}`);
}
