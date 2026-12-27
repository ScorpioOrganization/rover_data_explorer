// The v0.2 story (task M3.20): radio coverage, blind spots and health check from the templates in
// templates/, the area condition of the map, and the first run. Numbers are those of the fixtures
// m3_pose_gap (cases/m3_pose_gap.rs: 180 s, the pose has a hole from 60 s to 120 s, the radio
// signal is -60, -75 and -90 dBm in the three minutes) and m3_v1_no_pose (no robot_pose).
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  dropField,
  HAS_DEFINITIONS,
  ingestAndOpen,
  newView,
  resetSessionNamed,
  searchTree,
  sessionRowNamed,
  viewBodies,
} from "./helpers";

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
    // time per state needs the state role, which the definitions' rules give
    if (HAS_DEFINITIONS) {
      const cancel = tile("autonomy_manager_state.state")
        .getByRole("listitem")
        .filter({ hasText: "CANCEL" });
      await expect(cancel).toContainText("1 min 20 s");
    }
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

/**
 * What a user meets at the x `remove` of a chip: whether it lies inside its shelf, how far it is from
 * the right edge of the inspector (a scrollbar drawn over the content is up to 12 px wide) and
 * whether a click at its centre reaches it.
 */
const reach = (remove: Locator) =>
  remove.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const column = el.closest(".rde-workspace-side") as HTMLElement;
    const shelf = (el.closest("[data-shelf]") as HTMLElement).getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const inspector = el.closest(".rde-inspector") as HTMLElement;
    return {
      inShelf: r.left >= shelf.left && r.right <= shelf.right,
      clear: column.getBoundingClientRect().right - r.right >= 12,
      hit: at !== null && el.contains(at),
      wide: r.width >= 12,
      scrollsSideways:
        inspector.scrollWidth > inspector.clientWidth || column.scrollWidth > column.clientWidth,
    };
  });
const REACHED = { inShelf: true, clear: true, hit: true, wide: true, scrollsSideways: false };

test("the x of a chip with a long name can be clicked in a narrow inspector", async ({
  page,
  request,
}) => {
  await resetSessionNamed(request, POSE_GAP);
  await ingestAndOpen(page, POSE_GAP);
  await newView(page);
  const field = `${RADIO}.tx_throughput_bps`;
  await searchTree(page, "tx_throughput_bps");
  const inspector = page.locator('[data-panel="inspector"]');
  const chipsOf = (shelf: string) =>
    inspector.locator(`[data-shelf="${shelf}"]`).getByTestId("field-chip");
  for (const shelf of ["y", "tooltip"]) {
    const target = inspector.locator(`[data-shelf="${shelf}"]`);
    await target.scrollIntoViewIfNeeded();
    await dropField(page, field, target, async () => (await chipsOf(shelf).count()) === 1);
  }
  // a view condition on the Filter shelf, through its form
  const filter = inspector.locator('[data-shelf="filter"]');
  const condition = filter.locator('[data-testid^="condition-"]');
  const form = page.getByRole("dialog", { name: "New view filter" });
  await filter.scrollIntoViewIfNeeded();
  await dropField(page, field, filter, () => form.isVisible());
  await form.getByRole("textbox", { name: "Value", exact: true }).fill("5");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(condition).toHaveCount(1);

  await page.setViewportSize({ width: 1600, height: 500 }); // low: the inspector scrolls
  const removes = {
    y: chipsOf("y").getByRole("button", { name: `Remove ${field}` }),
    tooltip: chipsOf("tooltip").getByRole("button", { name: `Remove ${field}` }),
    filter: condition.getByRole("button", { name: "Remove", exact: true }),
  };
  const handle = page.getByRole("separator", { name: "Resize the inspector" });
  const width = async () => Number(await handle.getAttribute("aria-valuenow"));
  const check = async () => {
    for (const [shelf, remove] of Object.entries(removes)) {
      await remove.scrollIntoViewIfNeeded();
      expect(await reach(remove), `${shelf} at ${await width()} px`).toEqual(REACHED);
    }
  };
  await check(); // the default width
  await handle.focus();
  while ((await width()) > 180) await page.keyboard.press("ArrowRight");
  await check();
  // the end of the name is shown, it tells the fields of a topic apart
  const cut = chipsOf("y").locator(".rde-cut-start");
  expect(
    await cut.evaluate((el) => {
      const text = el.firstElementChild as HTMLElement;
      const [a, b] = [el.getBoundingClientRect(), text.getBoundingClientRect()];
      return b.width > a.width && Math.abs(b.right - a.right) < 2;
    }),
  ).toBe(true);
  for (const remove of Object.values(removes)) {
    await remove.click();
    await expect(remove).toHaveCount(0);
  }
});

test("a long workspace condition stays readable and removable in a narrow window", async ({
  page,
  request,
}) => {
  await resetSessionNamed(request, POSE_GAP);
  await ingestAndOpen(page, POSE_GAP);
  await page.getByRole("button", { name: "+ Condition" }).click();
  const form = page.getByTestId("condition-form");
  await form.getByRole("searchbox").fill("tx_throughput_bps");
  await form.getByRole("option", { name: "tx_throughput_bps" }).first().click();
  await form.getByRole("textbox", { name: "Value", exact: true }).fill("5");
  await form.getByLabel("Minimum duration in seconds").fill("5");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await page.setViewportSize({ width: 520, height: 900 });
  const chip = page.locator('.rde-condbar [data-testid^="condition-"]');
  // the whole text is shown, over several lines, and the x is inside the window
  const text = chip.locator(".rde-cut-start");
  await expect(text).toHaveText(/^routerboard_base_link_2_4ghz\.tx_throughput_bps .* 5/);
  expect(
    await text.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight > 20),
  ).toBe(true);
  const box = await chip.getByRole("button", { name: "Remove", exact: true }).boundingBox();
  expect(box && box.x + box.width).toBeLessThanOrEqual(520);
});

test("send rate, signal and current get axes of their own", async ({ page, request }) => {
  await resetSessionNamed(request, POSE_GAP);
  await ingestAndOpen(page, POSE_GAP);
  await newView(page);
  const y = page.locator('[data-panel="inspector"] [data-shelf="y"]');
  const chips = y.getByTestId("field-chip");
  // bit/s, dBm and A: three units
  const fields = [`${RADIO}.tx_throughput_bps`, `${RADIO}.signal_dbm`, "vesc1_current.data"];
  for (const [i, field] of fields.entries()) {
    await searchTree(page, field.split(".")[i === 2 ? 0 : 1] ?? field);
    await dropField(page, field, y, async () => (await chips.count()) === i + 1);
  }
  await expect(y.getByTestId("chip-axis")).toHaveText(["Left", "Right", "Left 2"]);

  // every line has a scale of its own: the drop from -60 to -90 dBm takes most of the plot height
  const download = page.waitForEvent("download");
  await page.locator('[data-panel="inspector"]').getByRole("button", { name: "SVG" }).click();
  const svg = await readFile(await (await download).path(), "utf8");
  const heights = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    // the lines are the unfilled paths 1.5 px wide, in the colours of the first three series
    return ["#e69f00", "#56b4e9", "#009e73"].map((color) => {
      const lines = [...doc.querySelectorAll(`path[stroke="${color}"][fill="none"]`)];
      const ys = lines.flatMap((p) =>
        [...(p.getAttribute("d") ?? "").matchAll(/[ML ]?(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) =>
          Number(m[2]),
        ),
      );
      return Math.max(...ys) - Math.min(...ys);
    });
  }, svg);
  const plot = await page.getByTestId("timeseries-plot").boundingBox();
  expect(heights[1]).toBeGreaterThan((plot?.height ?? 0) / 2); // the signal
  expect(heights[2]).toBeGreaterThan((plot?.height ?? 0) / 2); // the current

  // the menu moves the current to the axis of the signal; its own axis is gone
  await chips
    .nth(2)
    .getByRole("button", { name: /^vesc1_current\.data/ })
    .click();
  await page.getByRole("combobox", { name: "Axis" }).selectOption("Right");
  await page.keyboard.press("Escape");
  await expect(y.getByTestId("chip-axis")).toHaveText(["Left", "Right", "Right"]);
  // without the send rate the others are on one axis: nothing to tell apart
  await chips
    .nth(0)
    .getByRole("button", { name: /^Remove/ })
    .click();
  await expect(y.getByTestId("chip-axis")).toHaveCount(0);
});

test("a field picker takes the keys typed right after it opens", async ({ page, request }) => {
  await resetSessionNamed(request, POSE_GAP);
  await ingestAndOpen(page, POSE_GAP);
  await newView(page);
  await expect(viewBodies(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Add a field to X", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Add a field to X", exact: true });
  const search = picker.getByRole("searchbox");
  await expect(search).toBeFocused();
  // "n" is the shortcut of New view and Space the one of play: not here
  await page.keyboard.type("n x");
  await expect(search).toHaveValue("n x");
  await expect(viewBodies(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);

  // a menu opened with the keyboard has its first item ready for Enter
  await page.getByRole("button", { name: "Export", exact: true }).first().press("Enter");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
});

test("Escape in the field search of the guided setup keeps the setup open", async ({
  page,
  request,
}) => {
  await resetSessionNamed(request, POSE_GAP);
  await ingestAndOpen(page, POSE_GAP);
  await page.getByTestId("start-panel").getByRole("button", { name: "Guided setup" }).click();
  const setup = dialog(page, "Guided setup");
  await setup.getByRole("button", { name: /^Value over time/ }).click();
  const search = setup.getByRole("searchbox");
  await search.fill("signal");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(setup).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(setup).toHaveCount(0);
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
