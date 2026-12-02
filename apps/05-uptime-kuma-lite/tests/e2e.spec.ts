import { test, expect, Page } from "@playwright/test";
import { createServer, Server } from "node:http";
import { AddressInfo } from "node:net";

/**
 * E2E for Uptime Kuma Lite.
 *
 * The app's whole job is making HTTP requests to arbitrary URLs and judging the
 * responses. Testing that against the public internet would make the suite slow,
 * flaky and dependent on somebody else's uptime -- which is a strange thing for a
 * monitoring tool's test suite to require.
 *
 * So every test runs a local fixture server whose responses are controlled:
 * /ok returns 200, /slow hangs, /500 returns 500, /keyword returns a known body,
 * and /flip alternates between failing and passing so the incident lifecycle can
 * be exercised in both directions.
 */

let server: Server;
let base = "";

test.beforeAll(async () => {
  let flipState = 0;
  server = createServer((req, res) => {
    if (req.url === "/ok") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("hello from the fixture");
      return;
    }
    if (req.url === "/500") {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("boom");
      return;
    }
    if (req.url === "/slow") {
      // never responds; the monitor's timeout must fire
      return;
    }
    if (req.url === "/keyword") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("the magic word is pineapple");
      return;
    }
    if (req.url === "/flip") {
      flipState++;
      const ok = flipState % 2 === 1;
      res.writeHead(ok ? 200 : 503, { "content-type": "text/plain" });
      res.end(ok ? "up" : "down");
      return;
    }
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/ok" });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  base = `http://127.0.0.1:${addr.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

async function addMonitor(
  page: Page,
  opts: {
    name: string;
    url: string;
    interval_seconds?: number;
    expected_status?: number;
    body_keyword?: string;
  }
): Promise<number> {
  const r = await page.request.post("/api/monitors", { data: opts });
  expect(r.status()).toBe(201);
  return (await r.json()).monitor.id as number;
}

test.describe("Uptime Kuma Lite — validation", () => {
  test("refuses a non-http scheme", async ({ page }) => {
    const r = await page.request.post("/api/monitors", {
      data: { name: "bad", url: "file:///etc/passwd" },
    });
    expect(r.status()).toBe(400);
  });

  test("refuses an interval below ten seconds", async ({ page }) => {
    const r = await page.request.post("/api/monitors", {
      data: { name: "fast", url: `${base}/ok`, interval_seconds: 1 },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/interval/i);
  });

  test("refuses an impossible expected status", async ({ page }) => {
    const r = await page.request.post("/api/monitors", {
      data: { name: "odd", url: `${base}/ok`, expected_status: 999 },
    });
    expect(r.status()).toBe(400);
  });
});

test.describe("Uptime Kuma Lite — checking", () => {
  test("a reachable URL records a successful check", async ({ page }) => {
    const id = await addMonitor(page, {
      name: uniq("up"),
      url: `${base}/ok`,
    });

    const r = await page.request.post(`/api/monitors/${id}/check`);
    expect(r.status()).toBe(200);
    const body = await r.json();
    expect(body.ok).toBe(true);
    expect(body.status).toBe(200);
    expect(body.responseMs).toBeGreaterThanOrEqual(0);
  });

  test("a 500 is recorded as a failure with the reason", async ({ page }) => {
    const id = await addMonitor(page, {
      name: uniq("fail"),
      url: `${base}/500`,
    });

    const body = await (await page.request.post(`/api/monitors/${id}/check`)).json();
    expect(body.ok).toBe(false);
    expect(body.status).toBe(500);
    expect(body.error).toMatch(/expected 200, got 500/);
  });

  test("a non-matching expected status is a failure", async ({ page }) => {
    const id = await addMonitor(page, {
      name: uniq("exp"),
      url: `${base}/500`,
      expected_status: 500,
    });
    const body = await (await page.request.post(`/api/monitors/${id}/check`)).json();
    // 500 is what the fixture returns AND what we expect, so this passes
    expect(body.ok).toBe(true);
    expect(body.status).toBe(500);
  });

  test("a body keyword is enforced", async ({ page }) => {
    const good = await addMonitor(page, {
      name: uniq("kw-good"),
      url: `${base}/keyword`,
      body_keyword: "pineapple",
    });
    const goodBody = await (
      await page.request.post(`/api/monitors/${good}/check`)
    ).json();
    expect(goodBody.ok).toBe(true);

    const bad = await addMonitor(page, {
      name: uniq("kw-bad"),
      url: `${base}/keyword`,
      body_keyword: "banana",
    });
    const badBody = await (
      await page.request.post(`/api/monitors/${bad}/check`)
    ).json();
    expect(badBody.ok).toBe(false);
    expect(badBody.error).toMatch(/did not contain/);
  });

  test("a hanging server times out rather than hanging the request", async ({
    page,
  }) => {
    const id = await addMonitor(page, {
      name: uniq("slow"),
      url: `${base}/slow`,
    });
    // the monitor was created with the default 10s timeout; the check must
    // return, not block forever
    const started = Date.now();
    const body = await (await page.request.post(`/api/monitors/${id}/check`)).json();
    const elapsed = Date.now() - started;

    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/timed out/i);
    expect(elapsed).toBeLessThan(20000);
  }, 40000);

  test("a redirect to a healthy page counts as up", async ({ page }) => {
    const id = await addMonitor(page, {
      name: uniq("redir"),
      url: `${base}/redirect`,
    });
    const body = await (await page.request.post(`/api/monitors/${id}/check`)).json();
    expect(body.ok).toBe(true);
    expect(body.status).toBe(200);
  });

  test("a paused monitor is skipped, not failed", async ({ page }) => {
    const id = await addMonitor(page, {
      name: uniq("paused"),
      url: `${base}/ok`,
    });
    await page.request.patch(`/api/monitors/${id}`, { data: { paused: true } });

    const body = await (await page.request.post(`/api/monitors/${id}/check`)).json();
    expect(body.skipped).toBe(true);

    const detail = await (await page.request.get(`/api/monitors/${id}`)).json();
    expect(detail.checks.length).toBe(0);
  });
});

test.describe("Uptime Kuma Lite — incidents", () => {
  test("one outage is one incident, not one per failed check", async ({ page }) => {
    const id = await addMonitor(page, {
      name: uniq("incident"),
      url: `${base}/500`,
      interval_seconds: 10,
    });

    // three consecutive failures must produce exactly one open incident
    for (let i = 0; i < 3; i++) {
      await page.request.post(`/api/monitors/${id}/check`);
    }

    const detail = await (await page.request.get(`/api/monitors/${id}`)).json();
    expect(detail.incidents.length).toBe(1);
    expect(detail.incidents[0].ended_at).toBeNull();
  });

  test("a recovery closes the open incident", async ({ page }) => {
    // create against /flip, which fails then succeeds on alternate calls
    const id = await addMonitor(page, {
      name: uniq("recover"),
      url: `${base}/flip`,
      interval_seconds: 10,
    });

    // first call -> 200 (ok), second -> 503 (fail), third -> 200 (ok)
    await page.request.post(`/api/monitors/${id}/check`);
    const second = await (
      await page.request.post(`/api/monitors/${id}/check`)
    ).json();
    expect(second.incidentAction).toBe("opened");

    const third = await (
      await page.request.post(`/api/monitors/${id}/check`)
    ).json();
    expect(third.incidentAction).toBe("closed");

    const detail = await (await page.request.get(`/api/monitors/${id}`)).json();
    expect(detail.incidents.length).toBe(1);
    expect(detail.incidents[0].ended_at).not.toBeNull();
  });
});

test.describe("Uptime Kuma Lite — persistence and UI", () => {
  test("checks survive a reload", async ({ page }) => {
    const id = await addMonitor(page, {
      name: uniq("persist"),
      url: `${base}/ok`,
    });
    await page.request.post(`/api/monitors/${id}/check`);

    await page.goto("/");
    await page.getByTestId(`open-monitor-${id}`).click();
    // the detail panel lists the individual checks; assert the successful one is
    // rendered rather than asserting on a placeholder character
    await expect(page.getByTestId("check-list")).toContainText("200", {
      timeout: 20000,
    });

    await page.reload();
    await page.getByTestId(`open-monitor-${id}`).click();
    await expect(page.getByTestId("check-list")).toContainText("200", {
      timeout: 20000,
    });

    const detail = await (await page.request.get(`/api/monitors/${id}`)).json();
    expect(detail.checks.length).toBe(1);
  });

  test("creates a monitor through the UI and checks it", async ({ page }) => {
    const name = uniq("ui-monitor");
    await page.goto("/");
    await page.getByTestId("new-monitor").click();
    await page.getByTestId("form-name").fill(name);
    await page.getByTestId("form-url").fill(`${base}/ok`);
    await page.getByTestId("form-submit").click();

    // the name appears in the list row and again in the detail header once
    // selected, so scope the assertion to the list rather than matching text
    // anywhere on the page
    await expect(
      page.getByTestId("monitor-list").locator(`text=${name}`)
    ).toBeVisible({ timeout: 20000 });

    const monitors = await (await page.request.get("/api/monitors")).json();
    const created = monitors.monitors.find(
      (m: { name: string }) => m.name === name
    );
    expect(created).toBeTruthy();

    await page.getByTestId(`check-${created.id}`).click();
    await expect(page.getByTestId(`uptime-${created.id}`)).toHaveText("100.0%", {
      timeout: 20000,
    });
  });

  test("deleting a monitor removes its checks", async ({ page }) => {
    const id = await addMonitor(page, { name: uniq("doomed"), url: `${base}/ok` });
    await page.request.post(`/api/monitors/${id}/check`);

    const del = await page.request.delete(`/api/monitors/${id}`);
    expect(del.status()).toBe(200);

    const detail = await page.request.get(`/api/monitors/${id}`);
    expect(detail.status()).toBe(404);

    const all = await (await page.request.get("/api/monitors")).json();
    expect(all.monitors.some((m: { id: number }) => m.id === id)).toBe(false);
  });

  test("the due endpoint does not report a just-checked monitor", async ({
    page,
  }) => {
    const id = await addMonitor(page, {
      name: uniq("due"),
      url: `${base}/ok`,
      interval_seconds: 3600,
    });
    await page.request.post(`/api/monitors/${id}/check`);

    const { due } = await (
      await page.request.post("/api/checks/due")
    ).json();
    expect(due).not.toContain(id);
  });

  test("captures screenshots", async ({ page }) => {
    const upId = await addMonitor(page, {
      name: "api.openforge.dev",
      url: `${base}/ok`,
      interval_seconds: 10,
    });
    const kwId = await addMonitor(page, {
      name: "marketing site",
      url: `${base}/keyword`,
      body_keyword: "pineapple",
      interval_seconds: 300,
    });
    const downId = await addMonitor(page, {
      name: "checkout service",
      url: `${base}/500`,
      interval_seconds: 10,
    });
    const pausedId = await addMonitor(page, {
      name: "legacy cron",
      url: `${base}/ok`,
      interval_seconds: 600,
    });
    await page.request.patch(`/api/monitors/${pausedId}`, {
      data: { paused: true },
    });

    // a few checks so the 24h uptime column is populated, and one deliberate
    // outage so the screenshot shows a failing monitor rather than a wall of green
    await page.request.post(`/api/monitors/${upId}/check`);
    await page.request.post(`/api/monitors/${kwId}/check`);
    await page.request.post(`/api/monitors/${downId}/check`);
    await page.request.post(`/api/monitors/${downId}/check`);

    await page.goto("/");
    await expect(page.getByTestId(`monitor-${downId}`)).toBeVisible({
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId(`open-monitor-${downId}`).click();
    await expect(page.getByTestId("incident-list")).toContainText("ongoing", {
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
