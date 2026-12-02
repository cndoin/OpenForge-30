import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Plausible Lite.
 *
 * The tracker is tested through the real ingest endpoint, not by inserting rows.
 * That matters: the "new visitor" logic, the referrer reduction and the CORS
 * behaviour all live on the ingest path, and a suite that writes to the table
 * directly would pass while that path was broken.
 */

function uniq(prefix: string): string {
  return `${prefix}${Date.now()}.example.com`;
}

async function addSite(page: Page, domain: string): Promise<number> {
  const r = await page.request.post("/api/sites", { data: { domain } });
  expect(r.status()).toBe(201);
  return (await r.json()).site.id as number;
}

function beacon(domain: string, over: Record<string, unknown> = {}) {
  return {
    domain,
    path: "/",
    referrer: "",
    device: "desktop",
    browser: "Chrome",
    country: "US",
    visitor_id: "v-" + Math.random().toString(36).slice(2),
    ...over,
  };
}

test.describe("Plausible Lite — ingestion", () => {
  test("accepts a beacon and counts it", async ({ page }) => {
    const domain = uniq("accept");
    const id = await addSite(page, domain);

    const r = await page.request.post("/api/event", { data: beacon(domain) });
    expect(r.status()).toBe(202);

    const stats = await (
      await page.request.get(`/api/sites/${id}/stats?days=7`)
    ).json();
    expect(stats.totals.pageviews).toBe(1);
    expect(stats.totals.visitors).toBe(1);
  });

  test("the same visitor twice is one visitor, two pageviews", async ({
    page,
  }) => {
    const domain = uniq("samevisitor");
    const id = await addSite(page, domain);
    const b = beacon(domain, { visitor_id: "fixed-visitor" });

    await page.request.post("/api/event", { data: b });
    await page.request.post("/api/event", { data: b });

    const stats = await (
      await page.request.get(`/api/sites/${id}/stats?days=7`)
    ).json();
    expect(stats.totals.pageviews).toBe(2);
    expect(stats.totals.visitors).toBe(1);
    // one visitor, seen twice: they are a returning visitor, not a new one.
    // The earlier version counted pageviews here, which made "Returning" larger
    // than the total visitor count rendered next to it.
    expect(stats.totals.newVisitors + stats.totals.returning).toBeLessThanOrEqual(
      stats.totals.visitors
    );
  });

  test("an unknown domain is accepted and ignored, never a 5xx", async ({
    page,
  }) => {
    const r = await page.request.post("/api/event", {
      data: beacon("never-added.example.com"),
    });
    // 202, not 404: the visitor's browser cannot act on an error, and a script
    // deployed before its site is registered is a normal situation
    expect(r.status()).toBe(202);
    expect((await r.json()).ok).toBe(false);
  });

  test("malformed bodies never produce a 500", async ({ page }) => {
    const r = await page.request.post("/api/event", {
      headers: { "Content-Type": "text/plain" },
      data: "this is not json",
    });
    expect(r.status()).toBe(202);
  });

  test("CORS preflight is answered", async ({ page }) => {
    const r = await page.request.fetch("/api/event", { method: "OPTIONS" });
    expect(r.status()).toBe(204);
    expect(r.headers()["access-control-allow-origin"]).toBe("*");
  });

  test("the beacon response carries CORS so a browser can send it", async ({
    page,
  }) => {
    const r = await page.request.post("/api/event", {
      data: beacon("cors.example.com"),
    });
    expect(r.headers()["access-control-allow-origin"]).toBe("*");
  });

  test("referrer is reduced to a host, dropping the path and query", async ({
    page,
  }) => {
    const domain = uniq("ref");
    const id = await addSite(page, domain);
    await page.request.post("/api/event", {
      data: beacon(domain, {
        referrer: "https://news.ycombinator.com/item?id=123&utm=secret",
      }),
    });

    const stats = await (
      await page.request.get(`/api/sites/${id}/stats?days=7`)
    ).json();
    const refs = stats.referrers.map((r: { referrer: string }) => r.referrer);
    expect(refs).toContain("news.ycombinator.com");
    // the query string must not have been stored
    expect(JSON.stringify(stats)).not.toContain("utm=secret");
  });

  test("the tracking script is served as javascript with data-domain support", async ({
    page,
  }) => {
    const r = await page.request.get("/script.js");
    expect(r.status()).toBe(200);
    expect(r.headers()["content-type"]).toContain("javascript");
    const body = await r.text();
    expect(body).toContain("data-domain");
    expect(body).toContain("/api/event");
    expect(body).toContain("sendBeacon");
  });
});

test.describe("Plausible Lite — dashboard", () => {
  test("creating a site through the UI works and persists", async ({ page }) => {
    const domain = uniq("ui");
    await page.goto("/");
    await page.getByTestId("new-site-input").fill(domain);
    await page.getByTestId("add-site").click();

    await expect(page.locator(`text=${domain}`)).toBeVisible({
      timeout: 20000,
    });
    await page.reload();
    await expect(page.locator(`text=${domain}`)).toBeVisible({
      timeout: 20000,
    });
  });

  test("refuses a duplicate domain", async ({ page }) => {
    const domain = uniq("dupe");
    await addSite(page, domain);
    const again = await page.request.post("/api/sites", { data: { domain } });
    expect(again.status()).toBe(400);
    expect((await again.json()).error).toMatch(/already tracked/i);
  });

  test("refuses something that is not a domain", async ({ page }) => {
    const r = await page.request.post("/api/sites", {
      data: { domain: "not a domain" },
    });
    expect(r.status()).toBe(400);
  });

  test("a URL is reduced to its host", async ({ page }) => {
    const host = `url${Date.now()}.example.com`;
    const r = await page.request.post("/api/sites", {
      data: { domain: `https://www.${host}/some/path` },
    });
    expect(r.status()).toBe(201);
    expect((await r.json()).site.domain).toBe(host);
  });

  test("seeded traffic is spread across the window, not stacked on today", async ({
    page,
  }) => {
    const domain = uniq("seeded");
    const id = await addSite(page, domain);

    const r = await page.request.post("/api/seed", {
      data: { site_id: id, days: 30, count: 400 },
    });
    expect(r.status()).toBe(200);

    const stats = await (
      await page.request.get(`/api/sites/${id}/stats?days=30`)
    ).json();

    expect(stats.totals.pageviews).toBeGreaterThan(300);

    // This is the regression test for the real bug. The first implementation
    // posted to /api/event, which ignores client timestamps by design, so every
    // row landed at now() and the chart was one bar at the right edge. A count
    // assertion alone passed while the chart was meaningless.
    const nonEmptyDays = stats.series.filter(
      (d: { views: number }) => d.views > 0
    ).length;
    expect(nonEmptyDays).toBeGreaterThan(10);

    // and no single day may hold everything
    const maxDay = Math.max(
      ...stats.series.map((d: { views: number }) => d.views)
    );
    expect(maxDay).toBeLessThan(stats.totals.pageviews);
  });

  test("new plus returning never exceeds total visitors", async ({ page }) => {
    const domain = uniq("invariant");
    const id = await addSite(page, domain);
    await page.request.post("/api/seed", {
      data: { site_id: id, days: 14, count: 300 },
    });

    const stats = await (
      await page.request.get(`/api/sites/${id}/stats?days=14`)
    ).json();

    expect(stats.totals.newVisitors + stats.totals.returning).toBeLessThanOrEqual(
      stats.totals.visitors
    );
    expect(stats.totals.visitors).toBeGreaterThan(0);
  });

  test("captures screenshots with real data", async ({ page }) => {
    const domain = "openforge.dev";
    let id: number;
    const create = await page.request.post("/api/sites", {
      data: { domain },
    });
    if (create.status() === 201) {
      id = (await create.json()).site.id;
    } else {
      const list = await (await page.request.get("/api/sites")).json();
      id = list.sites.find(
        (s: { domain: string }) => s.domain === domain
      ).id;
    }

    await page.request.post("/api/seed", {
      data: { site_id: id, days: 30, count: 500 },
    });

    await page.goto("/");
    await page.getByTestId(`site-${id}`).click();
    await expect
      .poll(
        async () => {
          const s = await (
            await page.request.get(`/api/sites/${id}/stats?days=30`)
          ).json();
          return s.totals.pageviews as number;
        },
        { timeout: 40000 }
      )
      .toBeGreaterThan(100);

    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId("range-7").click();
    await expect(page.getByTestId("chart")).toBeVisible();
    await page.waitForTimeout(600);
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
