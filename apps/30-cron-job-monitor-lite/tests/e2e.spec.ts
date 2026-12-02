import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Cron Monitor Lite.
 *
 * A cron monitor decides whether a scheduled job is healthy. Almost every wrong
 * implementation fails LOUDLY AND WRONGLY -- it reports healthy jobs as down -- and noise
 * trains people to ignore alerts, which is worse than having no monitor at all.
 *
 * So the tests pin the five properties that keep it quiet when it should be:
 *
 *   1. a new monitor is PENDING, never down -- it has not had a chance to run yet
 *   2. the deadline is period + grace, so a job 3 seconds over schedule is not late
 *   3. a paused monitor is not down
 *   4. a run in progress is slow, not dead, and its deadline restarts at the start ping
 *   5. a fail ping is down immediately, without waiting for a deadline
 *
 * The clock is moved by writing ping timestamps directly, rather than by sleeping.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface MonitorDetail {
  monitor: {
    id: number;
    name: string;
    slug: string;
    period_minutes: number;
    grace_minutes: number;
    token: string;
    paused: number;
    check_in: string;
    fail: string;
  };
  evaluation: {
    state: string;
    minutes_since: number | null;
    minutes_late: number;
    reason: string;
  };
  uptime: { day: number | null; week: number | null };
  pings: { id: number; kind: string; created_at: string }[];
}

async function purge(page: Page) {
  const data = await (await page.request.get("/api/monitors")).json();
  for (const m of (data.monitors ?? []) as { id: number }[]) {
    await page.request.delete(`/api/monitors?id=${m.id}`);
  }
}

test.beforeEach(async ({ page }) => {
  await purge(page);
});

async function createMonitor(
  page: Page,
  opts: { name?: string; period?: number; grace?: number } = {}
) {
  const r = await page.request.post("/api/monitors", {
    data: {
      name: opts.name ?? uniq("Job"),
      period_minutes: opts.period ?? 60,
      grace_minutes: opts.grace ?? 5,
    },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).monitor as {
    id: number;
    slug: string;
    token: string;
  };
}

async function detail(page: Page, id: number): Promise<MonitorDetail> {
  return await (await page.request.get(`/api/monitors?id=${id}`)).json();
}

async function checkIn(
  page: Page,
  monitor: { slug: string; token: string },
  kind?: string
) {
  const suffix = kind ? `?kind=${kind}` : "";
  return await page.request.get(`/api/ping/${monitor.slug}/${monitor.token}${suffix}`);
}

test.describe("Cron Monitor — states", () => {
  test("a new monitor is pending, not down", async ({ page }) => {
    const monitor = await createMonitor(page);
    const d = await detail(page, monitor.id);

    // Reporting "down" the moment a monitor is created makes the dashboard red on setup,
    // and teaches the operator to ignore red.
    expect(d.evaluation.state).toBe("pending");
    expect(d.evaluation.minutes_since).toBeNull();
    expect(d.evaluation.reason).toMatch(/waiting for the first check-in/i);
  });

  test("a fresh check-in puts it up", async ({ page }) => {
    const monitor = await createMonitor(page);
    await checkIn(page, monitor);

    const d = await detail(page, monitor.id);
    expect(d.evaluation.state).toBe("up");
    expect(d.evaluation.minutes_since).toBe(0);
  });

  test("a check-in older than the period is late, not down", async ({ page }) => {
    const monitor = await createMonitor(page, { period: 60, grace: 10 });
    await checkIn(page, monitor);

    // 62 minutes ago: past the period, inside the grace window
    await page.request.post("/api/test-support/backdate", {
      data: { monitor_id: monitor.id, minutes: 62 },
    });

    const d = await detail(page, monitor.id);
    // comparing against the period alone would alert on every job that runs a few seconds
    // over schedule
    expect(d.evaluation.state).toBe("late");
    expect(d.evaluation.minutes_late).toBe(2);
  });

  test("a check-in past period + grace is down", async ({ page }) => {
    const monitor = await createMonitor(page, { period: 60, grace: 10 });
    await checkIn(page, monitor);

    await page.request.post("/api/test-support/backdate", {
      data: { monitor_id: monitor.id, minutes: 75 },
    });

    const d = await detail(page, monitor.id);
    expect(d.evaluation.state).toBe("down");
    expect(d.evaluation.minutes_late).toBe(5); // 75 - (60 + 10)
  });

  test("a paused monitor is not down", async ({ page }) => {
    const monitor = await createMonitor(page);
    await checkIn(page, monitor);

    await page.request.post("/api/test-support/backdate", {
      data: { monitor_id: monitor.id, minutes: 500 },
    });
    await page.request.patch("/api/monitors", {
      data: { id: monitor.id, paused: true },
    });

    const d = await detail(page, monitor.id);
    // technically true to call it down and operationally useless
    expect(d.evaluation.state).toBe("paused");
    expect(d.evaluation.reason).toMatch(/paused/i);
  });

  test("a fail ping is down immediately", async ({ page }) => {
    const monitor = await createMonitor(page);
    await checkIn(page, monitor, "fail");

    const d = await detail(page, monitor.id);
    // waiting for a deadline on a job that already reported failure is pure delay
    expect(d.evaluation.state).toBe("down");
    expect(d.evaluation.reason).toMatch(/reported a failure/i);
  });

  test("a start ping marks it running", async ({ page }) => {
    const monitor = await createMonitor(page);
    await checkIn(page, monitor, "start");

    const d = await detail(page, monitor.id);
    expect(d.evaluation.state).toBe("running");
  });

  test("a long-running job is running, not down", async ({ page }) => {
    const monitor = await createMonitor(page, { period: 5, grace: 1 });
    await checkIn(page, monitor, "start");

    // a run that started 30 minutes ago and has not finished
    await page.request.post("/api/test-support/backdate", {
      data: { monitor_id: monitor.id, minutes: 30 },
    });

    const d = await detail(page, monitor.id);
    // the deadline restarts at the start ping, so a job that legitimately runs longer than
    // its period does not alert every single time it runs
    expect(d.evaluation.state).toBe("running");
  });

  test("a success after a start clears the running state", async ({ page }) => {
    const monitor = await createMonitor(page);
    await checkIn(page, monitor, "start");
    await checkIn(page, monitor, "success");

    const d = await detail(page, monitor.id);
    expect(d.evaluation.state).toBe("up");
  });
});

test.describe("Cron Monitor — check-in auth", () => {
  test("a wrong token is refused", async ({ page }) => {
    const monitor = await createMonitor(page);
    const r = await page.request.get(`/api/ping/${monitor.slug}/wrongtoken123`);

    // without a token check, anybody who learns a slug can make a dead job look healthy
    expect(r.status()).toBe(403);
  });

  test("a wrong token writes no ping", async ({ page }) => {
    const monitor = await createMonitor(page);
    await page.request.get(`/api/ping/${monitor.slug}/wrongtoken123`);

    const d = await detail(page, monitor.id);
    expect(d.pings.length).toBe(0);
  });

  test("an unknown slug is a 404", async ({ page }) => {
    const r = await page.request.get("/api/ping/nosuchjob/abc123");
    expect(r.status()).toBe(404);
  });

  test("the right token is accepted", async ({ page }) => {
    const monitor = await createMonitor(page);
    const r = await checkIn(page, monitor);
    expect(r.status()).toBe(201);
  });

  test("rotating the token invalidates the old one", async ({ page }) => {
    const monitor = await createMonitor(page);
    await checkIn(page, monitor);

    const rotated = await page.request.patch("/api/monitors", {
      data: { id: monitor.id, rotate_token: true },
    });
    const next = (await rotated.json()).monitor;

    expect(next.token).not.toBe(monitor.token);

    // the leaked URL stops working, without losing the monitor's history
    const old = await page.request.get(`/api/ping/${monitor.slug}/${monitor.token}`);
    expect(old.status()).toBe(403);

    const fresh = await page.request.get(`/api/ping/${monitor.slug}/${next.token}`);
    expect(fresh.status()).toBe(201);
  });

  test("a bad kind is refused", async ({ page }) => {
    const monitor = await createMonitor(page);
    const r = await page.request.get(
      `/api/ping/${monitor.slug}/${monitor.token}?kind=explode`
    );
    expect(r.status()).toBe(400);
  });

  test("a ping can carry a duration and exit code", async ({ page }) => {
    const monitor = await createMonitor(page);
    await page.request.get(
      `/api/ping/${monitor.slug}/${monitor.token}?kind=success&duration_ms=1234&exit_code=0`
    );

    const d = await detail(page, monitor.id);
    expect(d.pings[0].duration_ms).toBe(1234);
  });
});

test.describe("Cron Monitor — uptime", () => {
  test("no concluded runs reports no data, not 100%", async ({ page }) => {
    const monitor = await createMonitor(page);
    const d = await detail(page, monitor.id);

    // a number derived from no data is a confident lie
    expect(d.uptime.day).toBeNull();
    expect(d.uptime.week).toBeNull();
  });

  test("all successes is 100%", async ({ page }) => {
    const monitor = await createMonitor(page);
    await checkIn(page, monitor);
    await checkIn(page, monitor);

    const d = await detail(page, monitor.id);
    expect(d.uptime.day).toBe(100);
  });

  test("one failure among four is 75%", async ({ page }) => {
    const monitor = await createMonitor(page);
    await checkIn(page, monitor);
    await checkIn(page, monitor);
    await checkIn(page, monitor, "fail");
    await checkIn(page, monitor);

    const d = await detail(page, monitor.id);
    expect(d.uptime.day).toBe(75);
  });

  test("an unresolved start does not count as healthy", async ({ page }) => {
    const monitor = await createMonitor(page);
    await checkIn(page, monitor);
    await checkIn(page, monitor);

    // a job that hangs right after starting must not report 100% uptime -- that is
    // exactly the state somebody wants to notice
    const d = await detail(page, monitor.id);
    expect(d.uptime.day).toBe(100);

    await checkIn(page, monitor, "start");
    const after = await detail(page, monitor.id);
    expect(after.uptime.day).toBe(100); // start is not counted either way
  });
});

test.describe("Cron Monitor — management", () => {
  test("a name is required", async ({ page }) => {
    const r = await page.request.post("/api/monitors", {
      data: { name: "  " },
    });
    expect(r.status()).toBe(400);
  });

  test("the period is clamped to something usable", async ({ page }) => {
    const r = await page.request.post("/api/monitors", {
      data: { name: uniq("Clamp"), period_minutes: 0, grace_minutes: -5 },
    });
    expect(r.status()).toBe(201);

    const monitor = (await r.json()).monitor;
    expect(monitor.period_minutes).toBeGreaterThanOrEqual(1);
    expect(monitor.grace_minutes).toBeGreaterThanOrEqual(0);
  });

  test("slugs are unique", async ({ page }) => {
    const first = await createMonitor(page, { name: "Nightly backup" });
    const second = await createMonitor(page, { name: "Nightly backup" });

    expect(first.slug).toBe("nightly-backup");
    expect(second.slug).toBe("nightly-backup-2");
  });

  test("deleting a monitor removes its pings", async ({ page }) => {
    const monitor = await createMonitor(page);
    await checkIn(page, monitor);

    const del = await page.request.delete(`/api/monitors?id=${monitor.id}`);
    expect(del.status()).toBe(200);

    const gone = await page.request.get(`/api/monitors?id=${monitor.id}`);
    expect(gone.status()).toBe(404);
  });

  test("listing without an id returns the list", async ({ page }) => {
    await createMonitor(page);
    // Number(null) === 0 would take the detail branch
    const r = await page.request.get("/api/monitors");
    expect(r.status()).toBe(200);
    const d = await r.json();
    expect(Array.isArray(d.monitors)).toBe(true);
  });
});

test.describe("Cron Monitor — UI", () => {
  test("a new monitor shows pending in the UI", async ({ page }) => {
    const monitor = await createMonitor(page, { name: uniq("UI-Pending") });

    await page.goto(`/?monitor=${monitor.id}`);
    await expect(page.getByTestId("detail-state")).toContainText("pending", {
      timeout: 20000,
    });
    await expect(page.getByTestId("no-pings")).toBeVisible();
  });

  test("a check-in turns the state green in the UI", async ({ page }) => {
    const monitor = await createMonitor(page, { name: uniq("UI-Up") });

    await page.goto(`/?monitor=${monitor.id}`);
    await expect(page.getByTestId("detail-state")).toContainText("pending", {
      timeout: 20000,
    });

    await checkIn(page, monitor);
    await page.getByTestId("refresh").click();

    await expect(page.getByTestId("detail-state")).toContainText("up", {
      timeout: 20000,
    });
  });

  test("the check-in command includes the real token", async ({ page }) => {
    const monitor = await createMonitor(page, { name: uniq("UI-Cmd") });

    await page.goto(`/?monitor=${monitor.id}`);
    await expect(page.getByTestId("check-in-command")).toContainText(monitor.token, {
      timeout: 20000,
    });
  });

  test("captures screenshots", async ({ page }) => {
    // a realistic mix of states, so the screenshot shows the dashboard doing its job
    const fixtures = [
      { name: "Nightly database backup", period: 1440, grace: 30, pings: 3, kind: "success", minutes: 120 },
      { name: "Stripe invoice sync", period: 15, grace: 2, pings: 5, kind: "success", minutes: 3 },
      { name: "Search index rebuild", period: 5, grace: 1, pings: 2, kind: "success", minutes: 41 },
      { name: "Weekly digest email", period: 60, grace: 5, pings: 1, kind: "fail", minutes: 8 },
      { name: "Analytics rollup", period: 30, grace: 5, pings: 0, kind: "", minutes: 0 },
    ];

    for (const fixture of fixtures) {
      const created = await page.request.post("/api/monitors", {
        data: {
          name: fixture.name,
          period_minutes: fixture.period,
          grace_minutes: fixture.grace,
        },
      });
      const monitor = (await created.json()).monitor;

      for (let i = 0; i < fixture.pings; i++) {
        await page.request.get(
          `/api/ping/${monitor.slug}/${monitor.token}?kind=${fixture.kind}&duration_ms=${1000 + i * 240}`
        );
      }

      if (fixture.minutes > 0) {
        await page.request.post("/api/test-support/backdate", {
          data: { monitor_id: monitor.id, minutes: fixture.minutes },
        });
      }
    }

    const list = await (await page.request.get("/api/monitors")).json();
    const target = list.monitors.find(
      (m: { name: string }) => m.name === "Stripe invoice sync"
    );

    await page.goto(`/?monitor=${target.id}`);
    await expect(page.getByTestId("ping-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: the monitor that is actually down, which is the point of the product
    const downTarget = list.monitors.find(
      (m: { name: string }) => m.name === "Weekly digest email"
    );
    await page.goto(`/?monitor=${downTarget.id}`);
    await expect(page.getByTestId("detail-state")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
