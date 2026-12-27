// The v0.1 story (task M2.21): debug a drive with time series, tables and conditions, on the
// session of fixtures/generated/drive_short_v3 (cases/drive_short_v3.rs: 10 min, vesc1_current
// every 0.5 s at 5.0 A with one 42.0 at T+00:05:00, vesc1_temperature every 10 s, HALT from
// T+00:03:00 to T+00:04:00). The steps share one page and run in order.
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import {
  clockSeconds,
  dropField,
  newView,
  numberAttr,
  resetSession,
  savedWorkspace,
  searchTree,
  sessionKey,
  sessionRow,
  SESSION_S,
  timelinePoint,
  treeField,
  HAS_DEFINITIONS,
  viewBodies,
  viewFrame,
  viewBoxes,
  viewOrder,
  sameBoxes,
} from "./helpers";

/** The HALT state as the UI shows it: its name, or its value without the definitions. */
const HALT = HAS_DEFINITIONS ? "HALT" : "2";

/** Session start in the UI's clock (UTC): 11:00:00 local at UTC+1 is 10:00:00 UTC. */
const START_CLOCK_S = 10 * 3600;

test.describe.serial("v0.1: debug a drive", () => {
  let page: Page;
  let key = "";

  test.beforeAll(async ({ browser }) => {
    // one page for the whole story; the options are those of the config's `use`
    const use = test.info().project.use;
    const context = await browser.newContext({
      baseURL: use.baseURL,
      timezoneId: use.timezoneId,
      locale: use.locale,
      viewport: use.viewport,
      acceptDownloads: true,
    });
    page = await context.newPage();
    await resetSession(page.request);
    // a reload with unsaved edits asks first (beforeunload); the steps wait for the save, so
    // any prompt is a leftover and may go
    page.on("dialog", (d) => void d.accept());
  });

  test.afterAll(async () => {
    await page.context().close();
  });

  const ts = () => viewBodies(page).and(page.locator('[data-kind="timeseries"]'));
  const table = () => viewBodies(page).and(page.locator('[data-kind="table"]'));
  const events = () => viewBodies(page).and(page.locator('[data-kind="events"]'));
  const chip = () => page.locator('[role="group"][data-testid^="condition-"]');
  const inspector = () => page.locator('[data-panel="inspector"]');

  test("1. the session picker ingests and opens the session", async () => {
    await page.goto("/");
    const row = sessionRow(page);
    await expect(row).toContainText("Not ingested");
    key = await sessionKey(page);
    // the progress may be short: record every state the cache cell goes through
    await row.evaluate((el) => {
      const seen: string[] = [];
      (window as unknown as { rdeSeen: string[] }).rdeSeen = seen;
      const note = () => {
        if (el.querySelector('[role="progressbar"]')) seen.push("progress");
        if (el.textContent?.includes("Ingesting")) seen.push("ingesting");
      };
      new MutationObserver(note).observe(el, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    await row.getByRole("button", { name: "Ingest", exact: true }).click();
    await expect(row).toContainText("Ingested", { timeout: 30_000 });
    const seen = await page.evaluate(() => (window as unknown as { rdeSeen: string[] }).rdeSeen);
    expect(seen, "the row showed the ingest progress").toContain("progress");
    // the saved workspace is asked for once on open (204: none yet); edits wait for that answer
    const firstLoad = page.waitForResponse((r) => r.url().includes("/workspaces/default"));
    await row.getByRole("button", { name: "Open", exact: true }).click();
    expect((await firstLoad).status()).toBe(204);
    await expect(page.getByTestId("empty-hint")).toContainText("No views yet");
  });

  test("2. a new view asks for fields", async () => {
    await newView(page);
    await expect(viewBodies(page)).toHaveCount(1);
    await expect(viewBodies(page).first()).toContainText(
      "Drag fields from the data tree onto X, Y, Color",
    );
  });

  test("3. vesc1_current.data dragged onto Y makes a time series", async () => {
    await searchTree(page, "vesc1_current");
    const y = inspector().locator('[data-shelf="y"]');
    await dropField(
      page,
      "vesc1_current.data",
      y,
      async () => (await y.getByTestId("field-chip").count()) === 1,
    );
    await expect(ts()).toHaveCount(1);
    await expect.poll(() => numberAttr(ts(), "data-rows-in-window")).toBeGreaterThanOrEqual(1200);
  });

  test("4. a double click adds a second series on its own times", async () => {
    await searchTree(page, "vesc1_temperature");
    await treeField(page, "vesc1_temperature.data").dblclick();
    await expect(inspector().locator('[data-shelf="y"]').getByTestId("field-chip")).toHaveCount(2);
    await expect(inspector()).toContainText("Each series on its own times.");
    await expect(inspector().getByRole("combobox", { name: "Base topic" })).toHaveCount(0);
    // 1201 current samples and 61 temperatures
    await expect.poll(() => numberAttr(ts(), "data-rows-in-window")).toBe(1262);
  });

  test("5. a condition on the autonomy state finds the HALT minute", async () => {
    await page.getByRole("button", { name: "+ Condition" }).click();
    const form = page.getByTestId("condition-form");
    await form
      .getByRole("searchbox", { name: "Search fields" })
      .fill("autonomy_manager_state.state");
    await form.getByRole("option", { name: "autonomy_manager_state.state", exact: true }).click();
    await form.getByRole("combobox", { name: "Operator" }).selectOption({ label: "==" });
    if (HAS_DEFINITIONS) {
      await form.getByRole("combobox", { name: "Value" }).selectOption(HALT);
    } else {
      await form.getByRole("textbox", { name: "Value" }).fill(HALT);
    }
    await form.getByRole("button", { name: "Add" }).click();
    await expect(chip()).toHaveCount(1);
    await expect(chip()).toContainText(`autonomy_manager_state.state == ${HALT}`);
    await expect(chip().getByTestId("interval-count")).toHaveText("1 interval, 1:00");
  });

  test("6. Only these times keeps the HALT minute in the time series", async () => {
    await chip()
      .getByRole("combobox", { name: "Mode" })
      .selectOption({ label: "Only these times" });
    // 60 s at 2 Hz plus 6 temperature samples
    await expect
      .poll(() => numberAttr(ts(), "data-rows-after-conditions"))
      .toBeLessThanOrEqual(130);
    const after = (await numberAttr(ts(), "data-rows-after-conditions")) ?? 0;
    const inWindow = (await numberAttr(ts(), "data-rows-in-window")) ?? 0;
    expect(after).toBeGreaterThanOrEqual(100);
    expect(after).toBeLessThan(inWindow);
    test
      .info()
      .annotations.push({ type: "rows", description: `only HALT: ${after} of ${inWindow}` });
  });

  test("7. a table finds the one current spike and shows its record", async () => {
    await newView(page);
    await expect(viewBodies(page)).toHaveCount(2);
    await inspector().getByRole("combobox", { name: "Mark of the view" }).selectOption({
      label: "Table",
    });
    await expect(table()).toHaveCount(1);
    await searchTree(page, "vesc1_current");
    await dropField(
      page,
      "vesc1_current.data",
      table(),
      async () => (await table().locator("[data-table-row]").count()) > 0,
    );
    await chip().getByRole("combobox", { name: "Mode" }).selectOption({ label: "Highlight" });
    await expect.poll(() => numberAttr(table(), "data-rows-in-window")).toBe(1201);
    await table()
      .getByRole("textbox", { name: /^Filter/ })
      .fill(">40");
    const rows = table().locator("[data-table-row]");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("42");
    await rows.first().click();
    await expect(page.getByTestId("record-tree")).toContainText("data: 42.000000");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("record-tree")).toHaveCount(0);
  });

  test("8. an events view shows the HALT band; a click moves the playhead", async () => {
    await newView(page);
    await expect(viewBodies(page)).toHaveCount(3);
    await inspector().getByRole("combobox", { name: "Mark of the view" }).selectOption({
      label: "Events",
    });
    await expect(events()).toHaveCount(1);
    await searchTree(page, "autonomy_manager_state");
    const plot = () => events().getByTestId("events-plot");
    await dropField(
      page,
      "autonomy_manager_state.state",
      events(),
      async () => (await plot().count()) > 0,
    );
    // find the HALT band under the pointer (the bands are drawn on a canvas)
    const box = await plot().boundingBox();
    if (!box) throw new Error("no events plot");
    const y = box.y + box.height / 2;
    const label = events().getByTestId("events-tooltip-label");
    let haltX: number | null = null;
    for (let x = box.x + 2; x < box.x + box.width; x += 4) {
      await page.mouse.move(x, y);
      if ((await label.count()) > 0 && (await label.textContent()) === HALT) {
        haltX = x;
        break;
      }
    }
    expect(haltX, `a band labelled ${HALT}`).not.toBeNull();
    await page.mouse.click(haltX as number, y);
    const since = page.getByRole("switch", { name: "Since start" });
    if ((await since.getAttribute("aria-checked")) !== "true") await since.click();
    await expect(page.getByTestId("playhead-time")).toHaveText("T+00:03:00");

    // look check (M2.17/M2.19): the whole workspace, read by a person, not compared
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: test.info().outputPath(`workspace-${test.info().project.name}.png`),
      fullPage: true,
    });
  });

  test("9. a window drawn on the timeline drives every view; a double click resets it", async () => {
    const eventsFull = (await numberAttr(events(), "data-rows-in-window")) ?? 0;
    expect(eventsFull).toBeGreaterThan(0);
    const a = await timelinePoint(page, 120);
    const b = await timelinePoint(page, 360);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 10 });
    await page.mouse.up();
    // T+00:02:00 to T+00:06:00: 481 current samples and 25 temperatures (+-1 at the brush's
    // pixel resolution)
    await expect.poll(() => numberAttr(table(), "data-rows-in-window")).toBeLessThan(500);
    const tableRows = (await numberAttr(table(), "data-rows-in-window")) ?? 0;
    expect(Math.abs(tableRows - 481)).toBeLessThanOrEqual(4);
    await expect.poll(() => numberAttr(ts(), "data-rows-in-window")).toBeLessThan(600);
    const tsRows = (await numberAttr(ts(), "data-rows-in-window")) ?? 0;
    expect(Math.abs(tsRows - 506)).toBeLessThanOrEqual(5);
    // the events view follows as well: fewer state changes than in the whole session
    await expect.poll(() => numberAttr(events(), "data-rows-in-window")).toBeLessThan(eventsFull);
    const eventRows = (await numberAttr(events(), "data-rows-in-window")) ?? 0;
    expect(eventRows).toBeGreaterThan(0);
    test.info().annotations.push({
      type: "events rows",
      description: `window ${eventRows}, session ${eventsFull}`,
    });

    // the x axis of the time series starts at about T+00:02:00: the crosshair time at the left
    // edge of the plot. Its Time has no format of its own, so it reads like the timeline: since
    // start (switched on in step 8), then the clock.
    const plot = ts().getByTestId("timeseries-plot");
    const box = await plot.boundingBox();
    if (!box) throw new Error("no time series plot");
    const time = ts().getByTestId("ts-tooltip-time");
    const leftTime = async (): Promise<string | null> => {
      for (let x = box.x + 1; x < box.x + box.width / 2; x += 2) {
        await page.mouse.move(x, box.y + box.height / 2);
        if ((await time.count()) > 0) return (await time.textContent()) ?? "";
      }
      return null;
    };
    const since = page.getByRole("switch", { name: "Since start" });
    await expect(since).toHaveAttribute("aria-checked", "true");
    const sinceText = await leftTime();
    expect(sinceText, "a crosshair time at the left edge").toMatch(/^T\+/);
    expect(Math.abs(clockSeconds(sinceText ?? "") - 120)).toBeLessThanOrEqual(5);
    await page.mouse.move(0, 0);
    // the table's time column follows too, and "T+00:02:00.000" fits its column
    const timeCell = table().getByRole("gridcell").first();
    await expect(timeCell).toHaveText(/^T\+\d\d:\d\d:\d\d\.\d{3}$/);
    expect(
      await timeCell.evaluate((el) => el.scrollWidth <= el.clientWidth),
      "since start text fits the time column",
    ).toBe(true);
    await since.click();
    const clockText = await leftTime();
    expect(clockText, "a crosshair clock time at the left edge").toMatch(/^\d\d:/);
    expect(Math.abs(clockSeconds(clockText ?? "") - (START_CLOCK_S + 120))).toBeLessThanOrEqual(5);
    await page.mouse.move(0, 0);

    await page.getByTestId("timeline-brush").dblclick();
    await expect.poll(() => numberAttr(ts(), "data-rows-in-window")).toBe(1262);
    await expect.poll(() => numberAttr(table(), "data-rows-in-window")).toBe(1201);
    await expect.poll(() => numberAttr(events(), "data-rows-in-window")).toBe(eventsFull);
  });

  test("10. the time series exports its data as CSV", async () => {
    const frame = viewFrame(page, "timeseries");
    await frame.getByTestId("frame-title").click();
    await frame.getByRole("button", { name: "View menu" }).click();
    await page.getByRole("menuitem", { name: "Export" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "CSV data" }).click();
    const file = await (await download).path();
    const text = await readFile(file, "utf8");
    expect(text.split("\n")[0]).toBe("t_ns,time_utc,vesc1_current.data,vesc1_temperature.data");
  });

  test("11. a reload brings back the views, the condition and the layout", async () => {
    const before = await viewOrder(page);
    expect(before).toHaveLength(3);
    const boxesBefore = await viewBoxes(page);
    // the autosave has stored every edit, the reset window of step 9 included
    await expect
      .poll(async () => {
        const ws = await savedWorkspace(page.request, key);
        if (!ws) return "none";
        const w = ws.window;
        const full = w !== null && w.t1_ns - w.t0_ns >= SESSION_S * 1e9;
        return `${ws.views.length} views, ${ws.conditions.length} conditions, full window ${full}`;
      })
      .toBe("3 views, 1 conditions, full window true");
    await page.reload();
    await expect(viewBodies(page)).toHaveCount(3);
    await expect(chip()).toHaveCount(1);
    await expect(chip()).toContainText(`autonomy_manager_state.state == ${HALT}`);
    await expect(chip().getByTestId("interval-count")).toHaveText("1 interval, 1:00");
    expect(await viewOrder(page)).toEqual(before);
    // the dock layout is back: same places and sizes (a few px for rounding)
    await expect
      .poll(async () => {
        const after = await viewBoxes(page);
        return sameBoxes(after, boxesBefore, 3) ? "same" : `${after.join(" | ")}`;
      })
      .toBe("same");
    await expect.poll(() => numberAttr(ts(), "data-rows-in-window")).toBe(1262);
  });

  test("12. the workspace exports as JSON and imports again unchanged", async () => {
    const before = await viewOrder(page);
    const exportMenu = page.getByTestId("app-header").getByRole("button", { name: "Export" });
    await exportMenu.click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Export workspace (JSON)" }).click();
    const file = await (await download).path();
    const json = JSON.parse(await readFile(file, "utf8")) as { views: unknown[] };
    expect(json.views).toHaveLength(3);

    await exportMenu.click();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "Import workspace" }).click();
    await (await chooser).setFiles(file);
    // it would replace the open views, so it asks first (owner decision O1 of 2026-12-11); a list
    // of missing topics only comes for a file that does not fit the session
    const ask = page.getByRole("dialog", { name: "Replace the workspace" });
    await ask.getByRole("button", { name: "Replace", exact: true }).click();
    await expect(page.getByTestId("toast")).toContainText("Workspace imported.");
    await expect(page.getByText("These topics are not in this session")).toHaveCount(0);
    await expect(viewBodies(page)).toHaveCount(3);
    await expect(chip()).toHaveCount(1);
    expect(await viewOrder(page)).toEqual(before);
  });

  test("13. the fields of a shelf are reordered by dragging a chip and with the keyboard", async () => {
    await viewFrame(page, "timeseries").getByTestId("frame-title").click();
    const chips = inspector().locator('[data-shelf="y"]').getByTestId("field-chip");
    await expect(chips).toHaveCount(2);
    const names = () => chips.evaluateAll((all) => all.map((c) => c.textContent?.split(".")[0]));
    expect(await names()).toEqual(["vesc1_current", "vesc1_temperature"]);
    await chips.nth(0).dragTo(chips.nth(1));
    await expect.poll(names).toEqual(["vesc1_temperature", "vesc1_current"]);
    await chips
      .nth(0)
      .getByRole("button", { name: /^Remove/ })
      .focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect.poll(names).toEqual(["vesc1_current", "vesc1_temperature"]);
    await expect(chips.nth(1).getByRole("button", { name: /^Remove/ })).toBeFocused();
    // the text for screen readers stays inside its shelf, so a low window does not scroll the app
    const moved = inspector().locator('[data-shelf="y"]').getByTestId("shelf-moved");
    expect(
      await moved.evaluate((e) => (e as HTMLElement).offsetParent?.getAttribute("data-shelf")),
    ).toBe("y");
  });

  test("conditions request failing: the views do not pass filtered data off as fine", async () => {
    // carried from M2.15: what the views show while POST .../conditions fails. The views send the
    // conditions with their own query and the server applies them there; the conditions request
    // only gives the chip counts and the bands. A failed view query shows the view's error state.
    const fail = (route: import("@playwright/test").Route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        // the API error shape (docs/api.md "Errors")
        body: JSON.stringify({ error: { code: "internal", message: "e2e: request fails" } }),
      });
    const conditionsUrl = "**/api/v1/sessions/*/conditions";
    const queryUrl = "**/api/v1/sessions/*/query";
    const frame = viewFrame(page, "timeseries");
    const mode = chip().getByRole("combobox", { name: "Mode" });

    // 1. only the conditions request fails: the chip says so and shows no count; the time series
    // still shows the times the condition keeps (the server applied it), not all data
    await page.route(conditionsUrl, fail);
    await mode.selectOption({ label: "Only these times" });
    await expect(chip().getByRole("status")).toBeVisible();
    await expect(chip().getByTestId("interval-count")).toHaveCount(0);
    await expect
      .poll(() => numberAttr(ts(), "data-rows-after-conditions"))
      .toBeLessThanOrEqual(130);
    await expect(frame.getByTestId("timeseries-plot")).toBeVisible();
    const marker = await frame.locator("[data-reason]").count();
    test.info().annotations.push({
      type: "conditions failing",
      description: `time series shows the server filtered rows; own marker in the view: ${marker > 0}`,
    });

    // 2. the view query fails as well: the view shows its error state and no data at all
    await page.route(queryUrl, fail);
    await mode.selectOption({ label: "Exclude these times" });
    await expect(frame.locator('[data-reason="error"]')).toBeVisible();
    await expect(frame.getByRole("alert")).toContainText("Something went wrong");
    await expect(frame.getByTestId("timeseries-plot")).toHaveCount(0);

    // 3. the server answers again: counts and data come back
    await page.unroute(queryUrl);
    await page.unroute(conditionsUrl);
    await mode.selectOption({ label: "Highlight" });
    await expect(chip().getByTestId("interval-count")).toHaveText("1 interval, 1:00");
    await expect.poll(() => numberAttr(ts(), "data-rows-in-window")).toBe(1262);
    await expect(frame.getByTestId("timeseries-plot")).toBeVisible();
  });
});
