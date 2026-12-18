// The v0.2 story (task M3.20): radio coverage, blind spots and health check from the templates in
// templates/, the area condition of the map, and the first run. Numbers are those of the fixtures
// m3_pose_gap (cases/m3_pose_gap.rs: 180 s, the pose has a hole from 60 s to 120 s, the radio
// signal is -60, -75 and -90 dBm in the three minutes) and m3_v1_no_pose (no robot_pose).
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ingestAndOpen, resetSessionNamed, sessionRowNamed, viewBodies } from "./helpers";

const POSE_GAP = "00000000000000000030_2026-11-29_10_00_00";
const NO_POSE = "00000000000000000032_2026-03-21_23_20_39";
const RADIO = "routerboard_base_link_2_4ghz";

const header = (page: Page) => page.getByTestId("app-header");
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });

/** The card of the template `title` in the dialog or the start panel. */
const card = (scope: Locator, title: string) =>
  scope.getByRole("listitem", { name: title, exact: true });

/** The frame of the view with this title. */
const titled = (page: Page, title: string) =>
  page.getByTestId("frame").filter({
    has: page.getByTestId("frame-title").filter({ hasText: title }),
  });

/** New view, the arrow, From template. Returns the dialog. */
async function fromTemplate(page: Page): Promise<Locator> {
  await header(page).getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "From template" }).click();
  const d = dialog(page, "From template");
  await expect(d).toBeVisible();
  return d;
}

/** Applies Radio coverage from the start panel of the empty workspace. */
async function radioCoverage(page: Page): Promise<void> {
  // a real click: an invisible layer of the docking area must not take it
  await page
    .getByTestId("start-panel")
    .getByRole("button", { name: "Apply Radio coverage", exact: true })
    .click();
  await expect(viewBodies(page)).toHaveCount(4);
}

const cells = (view: Locator) => view.getByTestId("map2d");

test.describe("v0.2: from templates", () => {
  test.beforeEach(async ({ request }) => {
    await resetSessionNamed(request, POSE_GAP);
    await resetSessionNamed(request, NO_POSE);
  });

  test("radio coverage heatmap from template", async ({ page }) => {
    await ingestAndOpen(page, POSE_GAP);
    const d = await fromTemplate(page);
    const radio = card(d, "Radio coverage");
    await expect(radio).toContainText("4 views");
    await expect(radio).not.toContainText("left out");
    await radio.getByRole("button", { name: "Apply" }).click();
    await expect(d).toHaveCount(0);
    await expect(viewBodies(page)).toHaveCount(4);
    const heat = titled(page, `Signal ${RADIO} (worst per 2 m cell)`);
    await expect(cells(heat)).toHaveAttribute("data-cell-count", "30");
  });

  test("blind spots from template", async ({ page }) => {
    await ingestAndOpen(page, POSE_GAP);
    await radioCoverage(page);
    const d = await fromTemplate(page);
    await card(d, "Blind spots").getByRole("button", { name: "Apply" }).click();
    const confirm = dialog(page, "Replace the workspace");
    await expect(confirm).toContainText("This replaces your current views. Export them first?");
    await confirm.getByRole("button", { name: "Replace", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(d).toHaveCount(0);
    const been = titled(page, "Where the rover has been (samples per 2 m cell)");
    await expect(cells(been)).toHaveAttribute("data-cell-count", "30");
    await expect(titled(page, `Signal ${RADIO} distribution`)).toHaveCount(0);
  });

  test("health check from template", async ({ page }) => {
    await ingestAndOpen(page, POSE_GAP);
    await radioCoverage(page);
    const d = await fromTemplate(page);
    const health = card(d, "Health check");
    await expect(health).toContainText("1 view left out");
    await expect(health).toContainText("Temperatures: No topic for: motor temperatures");
    await health.getByRole("button", { name: "Apply" }).click();
    const download = page.waitForEvent("download");
    await dialog(page, "Replace the workspace")
      .getByRole("button", { name: "Export", exact: true })
      .click();
    // the file holds the workspace as it was before the template replaced it
    const file = await readFile(await (await download).path(), "utf8");
    const titles = (JSON.parse(file) as { views: { title: string }[] }).views.map((v) => v.title);
    expect(titles).toContain(`Signal ${RADIO} distribution`);

    // "Errors" is the label of errors_counter.data
    const tile = (field: string) =>
      titled(page, "Key figures").getByTestId("summary-tile").filter({ hasText: field });
    await expect(tile("Errors").getByTestId("summary-big")).toHaveText("3");
    await expect(tile(`${RADIO}.signal_dbm`).getByTestId("summary-big")).toHaveText("-90 dBm");
    const cancel = tile("autonomy_manager_state.state")
      .getByRole("listitem")
      .filter({ hasText: "CANCEL" });
    await expect(cancel).toContainText("1 min 20 s");
    await expect(titled(page, "Temperatures")).toHaveCount(0);
  });

  test("template on a session without pose", async ({ page }) => {
    await ingestAndOpen(page, NO_POSE);
    const d = await fromTemplate(page);
    const radio = card(d, "Radio coverage");
    await expect(radio).toContainText("2 views left out");
    await expect(radio.getByText("No topic for: rover pose")).toHaveCount(2);
    await radio.getByRole("button", { name: "Apply" }).click();
    await expect(d).toHaveCount(0);
    await expect(viewBodies(page)).toHaveCount(2);
    // both views have drawn their data before the absence of errors means anything
    for (const kind of ["timeseries", "histogram"]) {
      const body = viewBodies(page).and(page.locator(`[data-kind="${kind}"]`));
      await expect(body).toHaveAttribute("data-rows-in-window", /^[1-9]\d*$/);
      await expect(body.locator("canvas").first()).toBeVisible();
    }
    await expect(page.getByTestId("empty-state")).toHaveCount(0);
    await expect(page.getByTestId("map2d")).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
  });

  test("area brush adds an InArea condition", async ({ page }) => {
    await ingestAndOpen(page, POSE_GAP);
    await radioCoverage(page);
    const heat = titled(page, `Signal ${RADIO} (worst per 2 m cell)`);
    await expect(cells(heat)).toHaveAttribute("data-cell-count", "30");
    await heat.getByRole("button", { name: "Select area" }).click();
    const box = await heat.getByTestId("map2d-brush").boundingBox();
    if (!box) throw new Error("the map takes no area");
    // the left 40 %: only the first minute of the drive (x 0 to 30 m); the rest is at 1000 m
    await page.mouse.move(box.x + 2, box.y + 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6, { steps: 4 });
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height - 2, { steps: 4 });
    await page.mouse.up();
    await heat.getByRole("button", { name: "Add as condition" }).click();
    const chip = page
      .locator('[role="group"][data-testid^="condition-"]')
      .filter({ hasText: "Rover inside area (" });
    await expect(chip).toHaveCount(1);
    await expect(chip).toContainText("1 interval,");
    const x = /\(x (\S+) to (\S+),/.exec((await chip.textContent()) ?? "");
    expect(Number(x?.[1])).toBeLessThan(30);
    expect(Number(x?.[2])).toBeGreaterThan(30);
    expect(Number(x?.[2])).toBeLessThan(1000);
  });
});

test("first run starts the tour with the sample session", async ({ page, request }) => {
  test.setTimeout(120_000); // it ingests the 20 min sample first
  // every test has a fresh browser profile, so this is a first run
  type Listed = { key: string; is_sample: boolean };
  const list = (await (await request.get("/api/v1/sessions")).json()) as Listed[];
  const sample = list.find((s) => s.is_sample);
  if (!sample) throw new Error("the server lists no sample session");
  const gone = await request.delete(`/api/v1/sessions/${encodeURIComponent(sample.key)}/cache`);
  expect([204, 404]).toContain(gone.status());

  await page.goto("/");
  const welcome = page.getByRole("region", { name: "Welcome to Rover Data Explorer" });
  await expect(welcome).toContainText("synthetic sample");
  await welcome.getByRole("button", { name: "Open the sample session and take the tour" }).click();
  const step = (n: number) => page.getByText(`${n} / 7`, { exact: true });
  await expect(step(1)).toBeVisible({ timeout: 45_000 });
  await expect(page).toHaveURL(/#\/session\//);
  for (let n = 2; n <= 7; n++) {
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(step(n)).toBeVisible();
  }
  await expect(page.getByRole("dialog", { name: "Start from a template" })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(step(7)).toHaveCount(0);

  // the picker again, after a real reload (a change of the hash alone is none)
  await page.goto("/#/sessions");
  await page.reload();
  await expect(sessionRowNamed(page, POSE_GAP)).toBeVisible();
  await expect(welcome).toHaveCount(0);
});
