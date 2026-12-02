import { defineConfig, devices } from "@playwright/test";

// reuseExistingServer is false so a stale server from a previous run can never
// make a broken build look green. workers: 1 because every app shares one SQLite
// file, and parallel writers produce flaky tests that get blamed on the app.
export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45000,
  expect: { timeout: 10000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3009",
    screenshot: "only-on-failure",
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npx next start -p 3009",
    url: "http://127.0.0.1:3009",
    reuseExistingServer: false,
    timeout: 120000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
