// Two tabs on the same session (final review I3, ruling R-M2-44): a save based on a workspace
// another tab saved meanwhile is refused, nothing is overwritten, and the tab asks "Load theirs"
// or "Keep mine". Session of fixtures/generated/drive_short_v3, as v01-debug-drive.spec.ts.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  newView,
  resetSession,
  savedWorkspace,
  sessionKey,
  sessionRow,
  viewBodies,
} from "./helpers";

test.describe.serial("v0.1: two tabs on one session", () => {
  let context: BrowserContext;
  let a: Page;
  let b: Page;
  let key = "";

  const conflict = (page: Page) =>
    page.getByRole("dialog").filter({ hasText: "This workspace was changed in another tab" });

  /** The saved revision and view count, as the server has them. */
  const saved = async () => {
    const ws = (await savedWorkspace(a.request, key)) as { views: unknown[]; revision?: number };
    return ws === null ? null : { views: ws.views.length, revision: ws.revision ?? 0 };
  };

  /** Opens the session in `page` from the picker; its first load answers `status`. */
  const open = async (page: Page, status: number) => {
    const firstLoad = page.waitForResponse((r) => r.url().includes("/workspaces/default"));
    await sessionRow(page).getByRole("button", { name: "Open", exact: true }).click();
    expect((await firstLoad).status()).toBe(status);
  };

  test.beforeAll(async ({ browser }) => {
    const use = test.info().project.use;
    context = await browser.newContext({
      baseURL: use.baseURL,
      timezoneId: use.timezoneId,
      locale: use.locale,
      viewport: use.viewport,
    });
    a = await context.newPage();
    b = await context.newPage();
    for (const page of [a, b]) page.on("dialog", (d) => void d.accept());
    await resetSession(a.request);
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("1. both tabs open the session with no saved workspace", async () => {
    await a.goto("/");
    key = await sessionKey(a);
    const row = sessionRow(a);
    await row.getByRole("button", { name: "Ingest", exact: true }).click();
    await expect(row).toContainText("Ingested", { timeout: 30_000 });
    await open(a, 204);
    await b.goto("/");
    await expect(sessionRow(b)).toContainText("Ingested");
    await open(b, 204);
    await expect(b.locator(".rde-empty-hint")).toContainText("No views yet");
  });

  test("2. tab A saves a view", async () => {
    await newView(a);
    await expect.poll(saved).toEqual({ views: 1, revision: 1 });
  });

  test("3. tab B's stale save is refused and asks", async () => {
    await newView(b);
    await expect(conflict(b)).toBeVisible();
    // nothing of tab A was overwritten
    await expect.poll(saved).toEqual({ views: 1, revision: 1 });
  });

  test("4. Load theirs shows tab A's workspace and saves on from it", async () => {
    await conflict(b).getByRole("button", { name: "Load theirs" }).click();
    await expect(conflict(b)).toHaveCount(0);
    await expect(viewBodies(b)).toHaveCount(1);
    await newView(b);
    await expect.poll(saved).toEqual({ views: 2, revision: 2 });
  });

  test("5. Keep mine saves tab A's workspace over tab B's on purpose", async () => {
    await newView(a);
    await expect(conflict(a)).toBeVisible();
    await expect.poll(saved).toEqual({ views: 2, revision: 2 });
    await conflict(a).getByRole("button", { name: "Keep mine" }).click();
    await expect(conflict(a)).toHaveCount(0);
    await expect(viewBodies(a)).toHaveCount(2);
    await expect.poll(saved).toEqual({ views: 2, revision: 3 });
  });
});
