// Playwright end to end tests (e2e/), run by ./docker/e2e.sh in the official Playwright image
// against the release image (docker/compose.e2e.yml). See docs/development.md, "End to end tests".
import { defineConfig, devices } from "@playwright/test";

// Setting PLAYWRIGHT_BASE_URL: where the app answers. Default http://rde-app:8080, the app service
// of docker/compose.e2e.yml (its RDE_ALLOWED_HOSTS lets Host and Origin "rde-app" through).
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://rde-app:8080";

// Specs that need WebGPU run in the project chromium-webgpu. The other browsers skip them, except
// scene3d_shell.spec.ts, which checks the view without WebGPU too, and scene3d_gap.spec.ts, whose
// timeline lane needs no WebGPU.
const WEBGPU_SPECS = /(r3v_wasm|scene3d_.*)\.spec\.ts$/;
const NO_WEBGPU_IGNORE = /(r3v_wasm|scene3d_(?!shell\.|gap\.).*)\.spec\.ts$/;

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
      testIgnore: NO_WEBGPU_IGNORE,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1600, height: 1000 } },
    },
    {
      name: "firefox",
      testIgnore: NO_WEBGPU_IGNORE,
      use: { ...devices["Desktop Firefox"], viewport: { width: 1600, height: 1000 } },
    },
    {
      name: "chromium-webgpu",
      testMatch: WEBGPU_SPECS,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1600, height: 1000 },
        // The full Chromium build: the default headless shell has no WebGPU and ignores the
        // secure origin flag below.
        channel: "chromium",
        launchOptions: {
          args: [
            // WebGPU is off by default in headless Chromium on Linux.
            "--enable-unsafe-webgpu",
            // Dawn draws through Vulkan on Linux.
            "--enable-features=Vulkan",
            // The software adapter: the containers have no GPU.
            "--use-webgpu-adapter=swiftshader",
            // The next four keep the device alive when a canvas is presented. Without them
            // headless Chromium destroys every GPU device on the first frame drawn to a canvas.
            "--use-angle=swiftshader",
            "--use-vulkan=swiftshader",
            "--disable-vulkan-surface",
            "--disable-gpu-compositing",
            // The e2e host is plain http and not localhost, so no secure context without this,
            // and no navigator.gpu.
            "--unsafely-treat-insecure-origin-as-secure=http://rde-app:8080",
          ],
        },
      },
    },
  ],
});
