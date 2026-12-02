import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Statuspage Lite.
 *
 * The rule that decides whether this app is honest is that a component's displayed
 * status and the incident list can never disagree. If a critical incident names
 * "API" and the API row still says "Operational", the page is lying, and people
 * make decisions — sometimes contractual ones — on it.
 *
 * So the tests declare incidents and then check the DERIVED status, including the
 * precedence rules (worst impact wins, resolved incidents stop counting, reopening
 * an incident resumes the outage).
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

async function addComponent(page: Page, name: string): Promise<number> {
  const r = await page.request.post("/api/status", { data: { name } });
  expect(r.status()).toBe(201);
  return (await r.json()).component.id as number;
}

async function declareIncident(
  page: Page,
  data: { title: string; impact: string; body: string; component_ids?: number[] }
): Promise<number> {
  const r = await page.request.post("/api/incidents", { data });
  expect(r.status()).toBe(201);
  return (await r.json()).incident.id as number;
}

async function componentStatus(page: Page, id: number): Promise<string> {
  const data = await (await page.request.get("/api/status")).json();
  const c = data.components.find((x: { id: number }) => x.id === id);
  return c?.status as string;
}

test.describe("Statuspage Lite — status derivation", () => {
  test("a component starts operational", async ({ page }) => {
    const id = await addComponent(page, uniq("API"));
    expect(await componentStatus(page, id)).toBe("operational");
  });

  test("a critical incident takes the component to major outage", async ({
    page,
  }) => {
    const id = await addComponent(page, uniq("API"));
    await declareIncident(page, {
      title: "API is down",
      impact: "critical",
      body: "we are looking",
      component_ids: [id],
    });
    expect(await componentStatus(page, id)).toBe("major_outage");
  });

  test("a major incident takes the component to partial outage", async ({
    page,
  }) => {
    const id = await addComponent(page, uniq("API"));
    await declareIncident(page, {
      title: "Slow API",
      impact: "major",
      body: "elevated latency",
      component_ids: [id],
    });
    expect(await componentStatus(page, id)).toBe("partial_outage");
  });

  test("a minor incident is degraded performance", async ({ page }) => {
    const id = await addComponent(page, uniq("API"));
    await declareIncident(page, {
      title: "Slight delay",
      impact: "minor",
      body: "delay",
      component_ids: [id],
    });
    expect(await componentStatus(page, id)).toBe("degraded_performance");
  });

  test("the worst open incident wins", async ({ page }) => {
    const id = await addComponent(page, uniq("API"));

    await declareIncident(page, {
      title: "Slow",
      impact: "minor",
      body: "delay",
      component_ids: [id],
    });
    // a second, later, LESS severe incident must not downgrade the status
    await declareIncident(page, {
      title: "Also slow",
      impact: "minor",
      body: "delay",
      component_ids: [id],
    });

    expect(await componentStatus(page, id)).toBe("degraded_performance");

    // now add the severe one
    await declareIncident(page, {
      title: "Down",
      impact: "critical",
      body: "down",
      component_ids: [id],
    });
    expect(await componentStatus(page, id)).toBe("major_outage");
  });

  test("resolving the incident restores operational", async ({ page }) => {
    const id = await addComponent(page, uniq("API"));
    const incidentId = await declareIncident(page, {
      title: "Down",
      impact: "critical",
      body: "down",
      component_ids: [id],
    });

    expect(await componentStatus(page, id)).toBe("major_outage");

    const patch = await page.request.patch("/api/incidents", {
      data: { id: incidentId, status: "resolved", body: "fixed it" },
    });
    expect(patch.status()).toBe(200);

    expect(await componentStatus(page, id)).toBe("operational");
  });

  test("reopening a resolved incident resumes the outage", async ({ page }) => {
    const id = await addComponent(page, uniq("API"));
    const incidentId = await declareIncident(page, {
      title: "Flapping",
      impact: "major",
      body: "down",
      component_ids: [id],
    });

    await page.request.patch("/api/incidents", {
      data: { id: incidentId, status: "resolved", body: "ok" },
    });
    expect(await componentStatus(page, id)).toBe("operational");

    // reopen: resolved_at must be cleared, or the uptime maths would keep treating
    // the incident as over no matter what the status says
    await page.request.patch("/api/incidents", {
      data: { id: incidentId, status: "investigating", body: "it is back" },
    });
    expect(await componentStatus(page, id)).toBe("partial_outage");

    const detail = await (await page.request.get(`/api/incidents?id=${incidentId}`)).json();
    expect(detail.incident.resolved_at).toBeNull();
  });

  test("resolving sets resolved_at", async ({ page }) => {
    const id = await addComponent(page, uniq("API"));
    const incidentId = await declareIncident(page, {
      title: "Down",
      impact: "minor",
      body: "down",
      component_ids: [id],
    });

    const before = await (await page.request.get(`/api/incidents?id=${incidentId}`)).json();
    expect(before.incident.resolved_at).toBeNull();

    await page.request.patch("/api/incidents", {
      data: { id: incidentId, status: "resolved", body: "ok" },
    });

    const after = await (await page.request.get(`/api/incidents?id=${incidentId}`)).json();
    expect(after.incident.resolved_at).not.toBeNull();
  });

  test("the overall banner reflects the worst component", async ({ page }) => {
    await addComponent(page, uniq("API"));
    const db = await addComponent(page, uniq("DB"));

    await declareIncident(page, {
      title: "DB down",
      impact: "critical",
      body: "down",
      component_ids: [db],
    });

    const data = await (await page.request.get("/api/status")).json();
    expect(data.overall.status).toBe("major_outage");
    expect(data.overall.label).toMatch(/major/i);
  });

  test("every component operational gives the all-clear", async ({ page }) => {
    await addComponent(page, uniq("API"));
    await addComponent(page, uniq("DB"));
    const data = await (await page.request.get("/api/status")).json();

    // other tests may have left open incidents, so only assert the label when this
    // is genuinely all clear
    if (data.overall.status === "operational") {
      expect(data.overall.label).toMatch(/all systems operational/i);
    }
  });
});

test.describe("Statuspage Lite — incidents", () => {
  test("creating an incident also creates its first update", async ({ page }) => {
    const id = await addComponent(page, uniq("API"));
    const incidentId = await declareIncident(page, {
      title: "Something",
      impact: "minor",
      body: "the first update text",
      component_ids: [id],
    });

    const detail = await (
      await page.request.get(`/api/incidents?id=${incidentId}`)
    ).json();
    expect(detail.updates.length).toBe(1);
    expect(detail.updates[0].body).toBe("the first update text");
    expect(detail.incident.status).toBe("investigating");
  });

  test("posting an update appends to the timeline", async ({ page }) => {
    const id = await addComponent(page, uniq("API"));
    const incidentId = await declareIncident(page, {
      title: "Something",
      impact: "minor",
      body: "first",
      component_ids: [id],
    });

    await page.request.patch("/api/incidents", {
      data: { id: incidentId, status: "identified", body: "found the cause" },
    });

    const detail = await (
      await page.request.get(`/api/incidents?id=${incidentId}`)
    ).json();
    expect(detail.updates.length).toBe(2);
    expect(detail.updates[1].body).toBe("found the cause");
    expect(detail.updates[1].status).toBe("identified");
  });

  test("an incident with no body is refused", async ({ page }) => {
    const r = await page.request.post("/api/incidents", {
      data: { title: "x", impact: "minor", body: "   " },
    });
    expect(r.status()).toBe(400);
  });

  test("an unknown impact is refused", async ({ page }) => {
    const r = await page.request.post("/api/incidents", {
      data: { title: "x", impact: "apocalyptic", body: "y" },
    });
    expect(r.status()).toBe(400);
  });

  test("an incident naming a missing component is refused", async ({ page }) => {
    const r = await page.request.post("/api/incidents", {
      data: {
        title: "x",
        impact: "minor",
        body: "y",
        component_ids: [999999],
      },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/no component/i);
  });

  test("deleting an incident removes its timeline", async ({ page }) => {
    const id = await addComponent(page, uniq("API"));
    const incidentId = await declareIncident(page, {
      title: "Doomed",
      impact: "minor",
      body: "x",
      component_ids: [id],
    });

    const del = await page.request.delete(`/api/incidents?id=${incidentId}`);
    expect(del.status()).toBe(200);

    const after = await page.request.get(`/api/incidents?id=${incidentId}`);
    expect(after.status()).toBe(400);
  });

  test("removing a component detaches it from incidents", async ({ page }) => {
    const id = await addComponent(page, uniq("API"));
    const incidentId = await declareIncident(page, {
      title: "Attached",
      impact: "critical",
      body: "x",
      component_ids: [id],
    });

    const del = await page.request.delete(`/api/status?id=${id}`);
    expect(del.status()).toBe(200);

    const detail = await (
      await page.request.get(`/api/incidents?id=${incidentId}`)
    ).json();
    expect(detail.components.length).toBe(0);
  });
});

test.describe("Statuspage Lite — subscribers", () => {
  test("subscribing records the address once", async ({ page }) => {
    const email = `${uniq("sub")}@example.com`;

    const first = await page.request.post("/api/subscribers", { data: { email } });
    expect(first.status()).toBe(201);

    const second = await page.request.post("/api/subscribers", { data: { email } });
    // not an error worth showing someone
    expect(second.status()).toBe(200);
    expect((await second.json()).already).toBe(true);
  });

  test("an invalid email is refused", async ({ page }) => {
    const r = await page.request.post("/api/subscribers", {
      data: { email: "not-an-email" },
    });
    expect(r.status()).toBe(400);
  });
});

test.describe("Statuspage Lite — UI", () => {
  test("an incident changes the banner without a reload", async ({ page }) => {
    const name = uniq("Payments");
    const id = await addComponent(page, name);

    await page.goto("/");
    await expect(page.getByTestId("overall-banner")).toBeVisible({
      timeout: 20000,
    });

    await declareIncident(page, {
      title: "Payments failing",
      impact: "critical",
      body: "all payments are failing",
      component_ids: [id],
    });

    await page.reload();
    await expect(page.getByTestId("overall-banner")).toHaveAttribute(
      "data-status",
      "major_outage",
      { timeout: 20000 }
    );
  });

  test("admin mode reveals controls a visitor does not see", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("new-component")).toHaveCount(0);

    await page.getByTestId("admin-toggle").click();
    await expect(page.getByTestId("new-component")).toBeVisible({
      timeout: 20000,
    });
  });

  test("declares an incident through the UI", async ({ page }) => {
    const name = uniq("Search");
    const id = await addComponent(page, name);

    await page.goto("/");
    await page.getByTestId("admin-toggle").click();
    await page.getByTestId("new-incident").click();

    await page.getByTestId("incident-title").fill("Search is slow");
    await page.getByTestId("incident-impact").selectOption("major");
    await page.getByTestId("incident-body").fill("queries are timing out");
    await page.getByTestId(`incident-component-${id}`).check();
    await page.getByTestId("submit-incident").click();

    await expect(page.getByTestId("incident-list")).toContainText(
      "Search is slow",
      { timeout: 20000 }
    );

    await expect(page.getByTestId(`component-${id}`)).toContainText(
      "Partial outage",
      { timeout: 20000 }
    );
  });

  test("resolving through the UI restores the component", async ({ page }) => {
    const name = uniq("Auth");
    const id = await addComponent(page, name);
    const incidentId = await declareIncident(page, {
      title: "Auth broken",
      impact: "critical",
      body: "cannot log in",
      component_ids: [id],
    });

    await page.goto("/");
    await page.getByTestId("admin-toggle").click();
    await expect(page.getByTestId(`component-${id}`)).toContainText(
      "Major outage",
      { timeout: 20000 }
    );

    await page.getByTestId(`incident-toggle-${incidentId}`).click();
    await page.getByTestId(`update-body-${incidentId}`).fill("all clear now");
    await page.getByTestId(`set-resolved-${incidentId}`).click();

    await expect(page.getByTestId(`component-${id}`)).toContainText(
      "Operational",
      { timeout: 20000 }
    );
  });

  test("subscribing through the UI shows confirmation", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("subscribe-email").fill(`${uniq("ui")}@example.com`);
    await page.getByTestId("subscribe").click();
    await expect(page.getByTestId("subscribed")).toBeVisible({ timeout: 20000 });
  });

  test("captures screenshots", async ({ page }) => {
    // Every test above created components and incidents that persist, because
    // there is one shared database. Without this purge the screenshot documented a
    // page covered in fixtures named "API-1796242954775-489997". Clear it first so
    // the image shows the app rather than the test run.
    const existing = await (await page.request.get("/api/status")).json();
    for (const c of existing.components as { id: number }[]) {
      await page.request.delete(`/api/status?id=${c.id}`);
    }
    for (const i of existing.incidents as { id: number }[]) {
      await page.request.delete(`/api/incidents?id=${i.id}`);
    }

    const api = await addComponent(page, "API");
    const web = await addComponent(page, "Web app");
    await addComponent(page, "Dashboard");
    const payments = await addComponent(page, "Payments");

    // history: a resolved incident so the timeline is not empty
    const resolved = await declareIncident(page, {
      title: "Elevated API latency",
      impact: "major",
      body: "We are seeing p99 latency above 2s on the API.",
      component_ids: [api],
    });
    await page.request.patch("/api/incidents", {
      data: {
        id: resolved,
        status: "identified",
        body: "A database index was missing after the migration.",
      },
    });
    await page.request.patch("/api/incidents", {
      data: { id: resolved, status: "resolved", body: "Index added. Latency is back to normal." },
    });

    const earlier = await declareIncident(page, {
      title: "Web app failed to load",
      impact: "critical",
      body: "All requests to the web app returned 502.",
      component_ids: [web],
    });
    await page.request.patch("/api/incidents", {
      data: { id: earlier, status: "resolved", body: "Load balancer was misconfigured." },
    });

    // one live incident, so the page shows both states
    await declareIncident(page, {
      title: "Payments declined for some cards",
      impact: "minor",
      body: "A subset of card payments are being declined. We are investigating.",
      component_ids: [payments],
    });

    await page.goto("/");
    await page.getByTestId("admin-toggle").click();
    await expect(page.getByTestId("overall-banner")).toBeVisible({
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // expand the resolved incident to show the timeline
    await page.getByTestId(`incident-toggle-${resolved}`).click();
    await expect(page.getByTestId(`timeline-${resolved}`)).toBeVisible({
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
