import { defineConfig, devices } from "@playwright/test";

/**
 * Layout tests need a real browser (happy-dom has no layout engine), so they live apart from `npm test`: run them with `npm run test:e2e`.
 * They emulate Chrome on an Android phone (Pixel 7: touch, mobile viewport, 2.625 pixel ratio, an "Android 14; Pixel 7 ... Chrome/" user agent).
 */
const PORT = 5173;

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["json", { outputFile: "test-results/e2e.json" }]],
  use: {
    ...devices["Pixel 7"],
    channel: "chrome", // the Chrome installed on this machine; no browser download needed
    baseURL: `http://localhost:${PORT}`,
    serviceWorkers: "block",
  },
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
