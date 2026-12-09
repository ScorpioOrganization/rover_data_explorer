// Playwright end to end tests (e2e/), run by ./docker/e2e.sh in the official Playwright image
// against the release image (docker/compose.e2e.yml). See docs/development.md, "End to end tests".
import { defineConfig, devices } from "@playwright/test";

// Setting PLAYWRIGHT_BASE_URL: where the app answers. Default http://rde-app:8080, the app service
// of docker/compose.e2e.yml (its RDE_ALLOWED_HOSTS lets Host and Origin "rde-app" through).
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://rde-app:8080";

export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  // The browsers share one server and one session cache: one test file and browser at a time.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // A whole story (ingest, three views, export, reload, import) runs in one serial group.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL,
    // Times in the UI are deterministic: the server and the browsers run in UTC.
    timezoneId: "UTC",
    locale: "en-US",
    viewport: { width: 1600, height: 1000 },
    acceptDownloads: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1600, height: 1000 } },
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"], viewport: { width: 1600, height: 1000 } },
    },
  ],
});
