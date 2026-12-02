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
    baseURL: "http://127.0.0.1:3030",
    screenshot: "only-on-failure",
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npx next start -p 3030",
    url: "http://127.0.0.1:3030",
    reuseExistingServer: false,
    timeout: 120000,
    stdout: "pipe",
    stderr: "pipe",
    // The /api/_test/backdate route moves ping timestamps backwards, which is the only way
    // to test a time-based monitor without sleeping for an hour. It is gated behind this
    // flag precisely because an endpoint that rewrites history could make a dead job look
    // healthy; with the flag unset it answers 404. Setting it only here means the flag is
    // demonstrably required -- remove it and the timing tests fail.
    env: {
      ALLOW_TEST_BACKDATE: "1",
    },
  },
});
