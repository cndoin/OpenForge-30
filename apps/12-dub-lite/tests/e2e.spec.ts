import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Dub Lite.
 *
 * A URL shortener is an open-redirect service by design, so the tests that matter
 * are the ones proving it is not a *blind* redirector:
 *
 *   - javascript:, data: and file: targets are refused
 *   - credentials in the URL are refused (they disguise the real host)
 *   - protocol-relative //host is refused
 *   - the redirect is not cacheable
 *   - a deactivated link stops redirecting
 *   - the click counter does not lose increments under concurrent hits
 *
 * The redirect itself is followed with `maxRedirects: 0` so the test inspects the
 * actual 302 and its Location header rather than ending up at the destination.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

const NO_FOLLOW = { maxRedirects: 0 };

interface Created {
  id: number;
  slug: string;
}

async function createLink(
  page: Page,
  data: Record<string, unknown>
): Promise<Created> {
  const r = await page.request.post("/api/links", { data });
  expect(r.status()).toBe(201);
  const body = await r.json();
  return { id: body.link.id, slug: body.link.slug };
}

test.describe("Dub Lite — target validation", () => {
  test("refuses javascript: targets", async ({ page }) => {
    const r = await page.request.post("/api/links", {
      data: { target: "javascript:alert(1)" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/http/i);
  });

  test("refuses data: targets", async ({ page }) => {
    const r = await page.request.post("/api/links", {
      data: { target: "data:text/html,<script>alert(1)</script>" },
    });
    expect(r.status()).toBe(400);
  });

  test("refuses file: targets", async ({ page }) => {
    const r = await page.request.post("/api/links", {
      data: { target: "file:///etc/passwd" },
    });
    expect(r.status()).toBe(400);
  });

  test("refuses protocol-relative targets", async ({ page }) => {
    const r = await page.request.post("/api/links", {
      data: { target: "//evil.example.com" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/protocol-relative/i);
  });

  test("refuses embedded credentials", async ({ page }) => {
    const r = await page.request.post("/api/links", {
      data: { target: "https://paypal.com@evil.example.com/login" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/credentials/i);
  });

  test("refuses a host with no dot", async ({ page }) => {
    const r = await page.request.post("/api/links", {
      data: { target: "http://intranet/wiki" },
    });
    expect(r.status()).toBe(400);
  });

  test("accepts a normal https URL", async ({ page }) => {
    const { slug } = await createLink(page, {
      target: "https://example.com/some/long/path?q=1",
    });
    expect(slug.length).toBeGreaterThan(0);
  });

  test("refuses a reserved slug", async ({ page }) => {
    const r = await page.request.post("/api/links", {
      data: { target: "https://example.com", slug: "api" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/reserved/i);
  });

  test("refuses a duplicate custom slug", async ({ page }) => {
    const slug = uniq("dupe");
    await createLink(page, { target: "https://example.com/1", slug });
    const r = await page.request.post("/api/links", {
      data: { target: "https://example.com/2", slug },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/already taken/i);
  });
});

test.describe("Dub Lite — redirecting", () => {
  test("redirects with a 302 to the target", async ({ page }) => {
    const { slug } = await createLink(page, {
      target: "https://example.com/landing",
    });

    const r = await page.request.get(`/${slug}`, NO_FOLLOW);
    expect(r.status()).toBe(302);
    expect(r.headers()["location"]).toBe("https://example.com/landing");
  });

  test("the redirect is not cacheable", async ({ page }) => {
    const { slug } = await createLink(page, { target: "https://example.com/x" });
    const r = await page.request.get(`/${slug}`, NO_FOLLOW);
    // a cached 302 would pin the destination and ignore later edits
    expect(r.headers()["cache-control"]).toContain("no-store");
  });

  test("a deactivated link stops redirecting", async ({ page }) => {
    const { id, slug } = await createLink(page, {
      target: "https://example.com/y",
    });

    const before = await page.request.get(`/${slug}`, NO_FOLLOW);
    expect(before.status()).toBe(302);

    await page.request.patch(`/api/links/${id}`, { data: { active: false } });

    const after = await page.request.get(`/${slug}`, NO_FOLLOW);
    expect(after.status()).toBe(404);
    expect(after.headers()["location"]).toBeUndefined();
  });

  test("an unknown slug returns an HTML page, not JSON", async ({ page }) => {
    const r = await page.request.get("/nosuchlink", NO_FOLLOW);
    expect(r.status()).toBe(404);
    expect(r.headers()["content-type"]).toContain("text/html");
    // a browser following a link must not be shown a wall of braces
    expect(await r.text()).toContain("Link unavailable");
  });

  test("an expired link returns 410", async ({ page }) => {
    const { slug } = await createLink(page, {
      target: "https://example.com/z",
      expires_in_hours: 0.0001,
    });
    await page.waitForTimeout(1200);

    const r = await page.request.get(`/${slug}`, NO_FOLLOW);
    expect(r.status()).toBe(410);
  });

  test("a click cap is enforced", async ({ page }) => {
    const { slug } = await createLink(page, {
      target: "https://example.com/capped",
      max_clicks: 2,
    });

    const first = await page.request.get(`/${slug}`, NO_FOLLOW);
    expect(first.status()).toBe(302);
    const second = await page.request.get(`/${slug}`, NO_FOLLOW);
    expect(second.status()).toBe(302);

    const third = await page.request.get(`/${slug}`, NO_FOLLOW);
    expect(third.status()).toBe(410);
    expect(await third.text()).toContain("click limit");
  });
});

test.describe("Dub Lite — click counting", () => {
  test("each redirect increments the counter exactly once", async ({ page }) => {
    const { id, slug } = await createLink(page, {
      target: "https://example.com/count",
    });

    for (let i = 0; i < 5; i++) {
      await page.request.get(`/${slug}`, NO_FOLLOW);
    }

    const detail = await (await page.request.get(`/api/links/${id}`)).json();
    expect(detail.link.clicks).toBe(5);
    expect(detail.recent.length).toBe(5);
  });

  test("concurrent redirects do not lose increments", async ({ page }) => {
    const { id, slug } = await createLink(page, {
      target: "https://example.com/race",
    });

    // Fire ten at once. A read-then-write counter would come out short.
    await Promise.all(
      Array.from({ length: 10 }, () =>
        page.request.get(`/${slug}`, NO_FOLLOW)
      )
    );

    const detail = await (await page.request.get(`/api/links/${id}`)).json();
    expect(detail.link.clicks).toBe(10);
  });

  test("the referrer is recorded as a host only", async ({ page }) => {
    const { id, slug } = await createLink(page, {
      target: "https://example.com/ref",
    });

    await page.request.get(`/${slug}`, {
      maxRedirects: 0,
      headers: {
        referer: "https://news.ycombinator.com/item?id=42&utm=secret",
      },
    });

    const detail = await (await page.request.get(`/api/links/${id}`)).json();
    const hosts = detail.byReferrer.map((r: { referrer: string }) => r.referrer);
    expect(hosts).toContain("news.ycombinator.com");
    // the query string must not have been stored
    expect(JSON.stringify(detail)).not.toContain("utm=secret");
  });

  test("a mobile user agent is classified as mobile", async ({ page }) => {
    const { id, slug } = await createLink(page, {
      target: "https://example.com/ua",
    });

    await page.request.get(`/${slug}`, {
      maxRedirects: 0,
      headers: {
        "user-agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
      },
    });

    const detail = await (await page.request.get(`/api/links/${id}`)).json();
    expect(detail.byDevice.some((d: { device: string }) => d.device === "mobile")).toBe(
      true
    );
  });
});

test.describe("Dub Lite — UI", () => {
  test("creates a link through the UI", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("new-target").fill("https://example.com/ui-test");
    await page.getByTestId("new-title").fill("UI test");
    await page.getByTestId("create-link").click();

    await expect(page.getByTestId("target-url")).toContainText(
      "example.com/ui-test",
      { timeout: 20000 }
    );

    const list = await (await page.request.get("/api/links")).json();
    expect(
      list.links.some((l: { target: string }) =>
        l.target.includes("example.com/ui-test")
      )
    ).toBe(true);
  });

  test("shows a validation error in the UI for a bad target", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("new-target").fill("javascript:alert(1)");
    await page.getByTestId("create-link").click();
    await expect(page.getByTestId("error-banner")).toBeVisible({
      timeout: 20000,
    });
  });

  test("stats update after a visit", async ({ page }) => {
    const { id, slug } = await createLink(page, {
      target: "https://example.com/stats",
    });

    await page.request.get(`/${slug}`, NO_FOLLOW);
    await page.request.get(`/${slug}`, NO_FOLLOW);

    await page.goto("/");
    await page.getByTestId(`open-link-${id}`).click();
    await expect(page.getByTestId("stat-clicks")).toHaveText("2", {
      timeout: 20000,
    });
  });

  test("deleting a link removes its clicks", async ({ page }) => {
    const { id, slug } = await createLink(page, {
      target: "https://example.com/doomed",
    });
    await page.request.get(`/${slug}`, NO_FOLLOW);

    const del = await page.request.delete(`/api/links/${id}`);
    expect(del.status()).toBe(200);

    const after = await page.request.get(`/api/links/${id}`);
    expect(after.status()).toBe(404);

    const redirect = await page.request.get(`/${slug}`, NO_FOLLOW);
    expect(redirect.status()).toBe(404);
  });

  test("captures screenshots", async ({ page }) => {
    const specs = [
      { target: "https://openforge.dev/getting-started", slug: "start", title: "Getting started" },
      { target: "https://openforge.dev/docs/self-hosting", slug: "docs", title: "Self-hosting docs" },
      { target: "https://github.com/cndoin/OpenForge-30", slug: "gh", title: "GitHub repo" },
    ];
    const created: { id: number; slug: string }[] = [];
    for (const s of specs) {
      created.push(await createLink(page, s));
    }

    // generate clicks so the chart and breakdowns are populated
    const referrers = [
      "https://news.ycombinator.com/item?id=1",
      "https://x.com/status/1",
      "https://google.com/search?q=openforge",
      "",
    ];
    const agents = [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148",
      "Mozilla/5.0 (X11; Linux x86_64) Firefox/121",
    ];

    for (const link of created) {
      for (let i = 0; i < 14; i++) {
        await page.request.get(`/${link.slug}`, {
          maxRedirects: 0,
          headers: {
            referer: referrers[i % referrers.length],
            "user-agent": agents[i % agents.length],
          },
        });
      }
    }

    await page.goto("/");
    await page.getByTestId(`open-link-${created[0].id}`).click();
    await expect(page.getByTestId("stat-clicks")).toHaveText("14", {
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId("back").click();
    await expect(page.getByTestId("link-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
