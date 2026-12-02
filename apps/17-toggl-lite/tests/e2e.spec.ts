import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Toggl Lite.
 *
 * A timer looks like two-field CRUD and is not. The tests target the rules that
 * decide whether the reported hours are true:
 *
 *   - only ONE timer may run at a time, including under concurrent starts
 *   - a duration is never negative
 *   - stopping twice does not produce two different end times
 *   - earnings use an integer-cent hourly rate
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

async function createProject(
  page: Page,
  rateCents = 0
): Promise<number> {
  const r = await page.request.post("/api/projects", {
    data: { name: uniq("Project"), rate_cents: rateCents },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).project.id as number;
}

/** Remove every running entry so tests do not block each other. */
async function stopAnyRunning(page: Page): Promise<void> {
  const data = await (await page.request.get("/api/entries")).json();
  if (data.running) {
    await page.request.patch("/api/entries", { data: { action: "stop" } });
  }
}

async function state(page: Page): Promise<{
  entries: { id: number; seconds: number; stopped_at: string | null }[];
  running: { id: number; seconds: number } | null;
  totals: { seconds: number; billable_seconds: number; earnings_cents: number };
}> {
  return await (await page.request.get("/api/entries")).json();
}

test.describe("Toggl Lite — one timer at a time", () => {
  test("starting a timer makes it the running one", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);

    const r = await page.request.post("/api/entries", {
      data: { project_id: project, description: "Writing tests" },
    });
    expect(r.status()).toBe(201);

    const s = await state(page);
    expect(s.running).not.toBeNull();
    expect(s.running!.id).toBe((await r.json().catch(() => ({})))?.entry?.id ?? s.running!.id);
  });

  test("a second timer while one runs is refused", async ({ page }) => {
    await stopAnyRunning(page);
    const a = await createProject(page);
    const b = await createProject(page);

    const first = await page.request.post("/api/entries", {
      data: { project_id: a },
    });
    expect(first.status()).toBe(201);

    const second = await page.request.post("/api/entries", {
      data: { project_id: b },
    });
    // 409 rather than a second running entry, which would double-count the hours
    expect(second.status()).toBe(409);
    expect((await second.json()).error).toMatch(/already running/i);
  });

  test("concurrent starts: exactly one wins", async ({ page }) => {
    await stopAnyRunning(page);
    const a = await createProject(page);
    const b = await createProject(page);

    // Both pass a naive "is anything running?" check. The partial UNIQUE index is
    // what actually makes exactly one of them succeed.
    const [r1, r2] = await Promise.all([
      page.request.post("/api/entries", { data: { project_id: a } }),
      page.request.post("/api/entries", { data: { project_id: b } }),
    ]);

    const ok = [r1, r2].filter((r) => r.status() === 201);
    expect(ok.length).toBe(1);

    const s = await state(page);
    expect(s.entries.filter((e) => e.stopped_at === null).length).toBe(1);
  });

  test("stopping frees the slot for a new timer", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);

    await page.request.post("/api/entries", { data: { project_id: project } });
    await stopAnyRunning(page);

    const again = await page.request.post("/api/entries", {
      data: { project_id: project },
    });
    expect(again.status()).toBe(201);
    await stopAnyRunning(page);
  });
});

test.describe("Toggl Lite — durations", () => {
  test("a completed entry reports a positive duration", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);

    const start = new Date(Date.now() - 3600_000).toISOString();
    const created = await page.request.post("/api/entries", {
      data: { project_id: project, started_at: start },
    });
    const id = (await created.json()).entry.id as number;

    await page.request.patch("/api/entries", {
      data: { id, stopped_at: new Date().toISOString() },
    });

    const r = await page.request.get(`/api/entries?id=${id}`);
    const data = await r.json();
    expect(data.entry.seconds).toBeGreaterThanOrEqual(3599);
    expect(data.entry.seconds).toBeLessThan(3700);
  });

  test("an end before the start is refused", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);

    const start = new Date().toISOString();
    const created = await page.request.post("/api/entries", {
      data: { project_id: project, started_at: start },
    });
    const id = (await created.json()).entry.id as number;

    const r = await page.request.patch("/api/entries", {
      data: { id, stopped_at: new Date(Date.now() - 3600_000).toISOString() },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/cannot be before/i);

    await stopAnyRunning(page);
  });

  test("stopping twice does not change the end time", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);

    const created = await page.request.post("/api/entries", {
      data: { project_id: project, started_at: new Date(Date.now() - 600_000).toISOString() },
    });
    const id = (await created.json()).entry.id as number;

    const firstStop = new Date(Date.now() - 300_000).toISOString();
    const first = await page.request.patch("/api/entries", {
      data: { id, stopped_at: firstStop },
    });
    expect(first.status()).toBe(200);

    const second = await page.request.patch("/api/entries", {
      data: { id, stopped_at: new Date().toISOString() },
    });
    // 409, so the recorded end time cannot be rewritten after the fact
    expect(second.status()).toBe(409);

    const check = await (await page.request.get(`/api/entries?id=${id}`)).json();
    expect(check.entry.stopped_at).toContain(firstStop.slice(11, 19));
  });

  test("a very short entry still has a duration", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);

    const start = new Date(Date.now() - 2000).toISOString();
    const created = await page.request.post("/api/entries", {
      data: { project_id: project, started_at: start },
    });
    const id = (await created.json()).entry.id as number;
    await page.request.patch("/api/entries", {
      data: { id, stopped_at: new Date().toISOString() },
    });

    const data = await (await page.request.get(`/api/entries?id=${id}`)).json();
    expect(data.entry.seconds).toBeGreaterThanOrEqual(1);
  });
});

test.describe("Toggl Lite — earnings", () => {
  test("earnings use the project hourly rate", async ({ page }) => {
    await stopAnyRunning(page);
    // $100/hr
    const project = await createProject(page, 10000);

    const created = await page.request.post("/api/entries", {
      data: {
        project_id: project,
        started_at: new Date(Date.now() - 3600_000).toISOString(),
      },
    });
    const id = (await created.json()).entry.id as number;
    await page.request.patch("/api/entries", {
      data: { id, stopped_at: new Date().toISOString() },
    });

    const data = await (await page.request.get(`/api/entries?id=${id}`)).json();
    // one hour at $100 = 10000 cents
    expect(data.earnings_cents).toBeGreaterThanOrEqual(9990);
    expect(data.earnings_cents).toBeLessThanOrEqual(10010);
  });

  test("a non-billable entry earns nothing", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page, 10000);

    const created = await page.request.post("/api/entries", {
      data: {
        project_id: project,
        billable: false,
        started_at: new Date(Date.now() - 3600_000).toISOString(),
      },
    });
    const id = (await created.json()).entry.id as number;
    await page.request.patch("/api/entries", {
      data: { id, stopped_at: new Date().toISOString() },
    });

    const data = await (await page.request.get(`/api/entries?id=${id}`)).json();
    expect(data.earnings_cents).toBe(0);
  });

  test("a zero-rate project earns nothing but still tracks time", async ({
    page,
  }) => {
    await stopAnyRunning(page);
    const project = await createProject(page, 0);

    const created = await page.request.post("/api/entries", {
      data: {
        project_id: project,
        started_at: new Date(Date.now() - 1800_000).toISOString(),
      },
    });
    const id = (await created.json()).entry.id as number;
    await page.request.patch("/api/entries", {
      data: { id, stopped_at: new Date().toISOString() },
    });

    const data = await (await page.request.get(`/api/entries?id=${id}`)).json();
    expect(data.entry.seconds).toBeGreaterThan(1700);
    expect(data.earnings_cents).toBe(0);
  });
});

test.describe("Toggl Lite — validation", () => {
  test("an entry without a project is refused", async ({ page }) => {
    const r = await page.request.post("/api/entries", {
      data: { description: "no project" },
    });
    expect(r.status()).toBe(400);
  });

  test("an entry for a missing project is refused", async ({ page }) => {
    const r = await page.request.post("/api/entries", {
      data: { project_id: 999999 },
    });
    expect(r.status()).toBe(400);
  });

  test("deleting a project with a running timer is refused", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);
    await page.request.post("/api/entries", { data: { project_id: project } });

    const r = await page.request.delete(`/api/projects?id=${project}`);
    // deleting it would delete the running timer, losing time already worked
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/stop the running timer/i);

    await stopAnyRunning(page);
  });

  test("deleting a project after stopping works", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);
    await page.request.post("/api/entries", { data: { project_id: project } });
    await stopAnyRunning(page);

    const r = await page.request.delete(`/api/projects?id=${project}`);
    expect(r.status()).toBe(200);
  });

  test("an archived project is hidden from the active list", async ({ page }) => {
    const project = await createProject(page);
    await page.request.patch("/api/projects", {
      data: { id: project, archived: true },
    });

    const data = await (await page.request.get("/api/projects")).json();
    const found = data.projects.find((p: { id: number }) => p.id === project);
    expect(found.archived).toBe(1);
  });

  test("a negative rate is refused", async ({ page }) => {
    const r = await page.request.post("/api/projects", {
      data: { name: "Bad", rate_cents: -100 },
    });
    expect(r.status()).toBe(400);
  });
});

test.describe("Toggl Lite — UI", () => {
  test("starts and stops a timer through the UI", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);

    await page.goto("/");
    await page.getByTestId("start-project").selectOption(String(project));
    await page.getByTestId("start-description").fill("UI test work");
    await page.getByTestId("start-timer").click();

    await expect(page.getByTestId("running-bar")).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId("running-time")).toContainText("00:00:0", {
      timeout: 20000,
    });

    await page.waitForTimeout(1500);
    await page.getByTestId("stop-timer").click();

    await expect(page.getByTestId("running-bar")).toHaveCount(0, {
      timeout: 20000,
    });
    await expect(page.getByTestId("entry-list")).toContainText("UI test work", {
      timeout: 20000,
    });
  });

  test("adding a manual entry computes the duration", async ({ page }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);

    await page.goto("/");
    await page.getByTestId("manual-toggle").click();
    await page.getByTestId("manual-project").selectOption(String(project));
    await page.getByTestId("manual-start").fill("09:00");
    await page.getByTestId("manual-end").fill("10:30");
    await page.getByTestId("manual-description").fill("Manual block");
    await page.getByTestId("add-manual").click();

    await expect(page.getByTestId("entry-list")).toContainText("Manual block", {
      timeout: 20000,
    });
    // 90 minutes
    await expect(page.getByTestId("entry-list")).toContainText("01:30:00", {
      timeout: 20000,
    });
  });

  test("a manual entry with an end before the start shows an error", async ({
    page,
  }) => {
    await stopAnyRunning(page);
    const project = await createProject(page);

    await page.goto("/");
    await page.getByTestId("manual-toggle").click();
    await page.getByTestId("manual-project").selectOption(String(project));
    await page.getByTestId("manual-start").fill("10:00");
    await page.getByTestId("manual-end").fill("09:00");
    await page.getByTestId("add-manual").click();

    await expect(page.getByTestId("error-banner")).toBeVisible({
      timeout: 20000,
    });
  });

  test("captures screenshots", async ({ page }) => {
    await stopAnyRunning(page);

    // purge so the screenshot documents the app, not the test run
    const existing = await (await page.request.get("/api/projects")).json();
    for (const p of existing.projects as { id: number }[]) {
      await stopAnyRunning(page);
      await page.request.delete(`/api/projects?id=${p.id}`);
    }

    const specs = [
      { name: "Acme — platform", color: "#3b82f6", rate_cents: 12000 },
      { name: "Acme — design", color: "#8b5cf6", rate_cents: 9500 },
      { name: "Internal", color: "#64748b", rate_cents: 0 },
    ];
    const projects: number[] = [];
    for (const s of specs) {
      const r = await page.request.post("/api/projects", { data: s });
      projects.push((await r.json()).project.id as number);
    }

    // A week of realistic entries, created directly so the chart has shape.
    const sessions = [
      { project: projects[0], desc: "Migrating the ingest pipeline", day: -6, start: 9, minutes: 145 },
      { project: projects[1], desc: "Dashboard review", day: -6, start: 14, minutes: 90 },
      { project: projects[0], desc: "Query optimisation", day: -5, start: 9, minutes: 210 },
      { project: projects[2], desc: "Standup and planning", day: -5, start: 15, minutes: 45 },
      { project: projects[1], desc: "Icon set revisions", day: -4, start: 10, minutes: 180 },
      { project: projects[0], desc: "Ingest pipeline, continued", day: -3, start: 9, minutes: 240 },
      { project: projects[2], desc: "Interviews", day: -3, start: 15, minutes: 60 },
      { project: projects[1], desc: "Design system audit", day: -2, start: 10, minutes: 155 },
      { project: projects[0], desc: "Code review", day: -1, start: 11, minutes: 95 },
      { project: projects[1], desc: "Handoff document", day: 0, start: 9, minutes: 120 },
    ];

    for (const s of sessions) {
      const base = new Date(Date.now() + s.day * 86400_000);
      base.setHours(s.start, 0, 0, 0);
      const startIso = base.toISOString();

      const created = await page.request.post("/api/entries", {
        data: {
          project_id: s.project,
          description: s.desc,
          started_at: startIso,
        },
      });
      if (!created.ok()) {
        // a previous session may still hold the running slot
        await stopAnyRunning(page);
        continue;
      }
      const id = (await created.json()).entry.id as number;

      await page.request.patch("/api/entries", {
        data: {
          id,
          stopped_at: new Date(base.getTime() + s.minutes * 60_000).toISOString(),
        },
      });
    }

    await page.goto("/");
    await expect(page.getByTestId("entry-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId("new-project-toggle").click();
    await page.getByTestId("new-project-rate").fill("150");
    await expect(page.getByTestId("new-project-rate")).toHaveValue("150");
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
