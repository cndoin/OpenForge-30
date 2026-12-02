import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Linktree Lite.
 *
 * A link-in-bio page is a list of URLs that OTHER PEOPLE will click, which makes it
 * different from a bookmark manager: a bad URL here is not a nuisance to its owner, it is
 * an attack on every visitor.
 *
 *   - `javascript:` and `data:` hrefs are refused at write time AND re-checked at click
 *     time, because a row edited directly in the database is caught at the last moment
 *   - every outbound link carries rel="noopener", or the opened page can navigate this one
 *   - clicks are counted on the server, in the same request as the redirect, so the
 *     number and the navigation cannot disagree
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface PageDetail {
  page: {
    id: number;
    slug: string;
    title: string;
    bio: string;
    theme: string;
    published: number;
  };
  links: {
    id: number;
    label: string;
    url: string;
    icon: string;
    clicks: number;
    click_count: number;
  }[];
  socials: { id: number; network: string; url: string }[];
  stats: { total_clicks: number; referrers: { referrer: string; n: number }[] };
}

async function purge(page: Page) {
  const data = await (await page.request.get("/api/pages")).json();
  for (const p of (data.pages ?? []) as { id: number }[]) {
    await page.request.delete(`/api/pages?kind=page&id=${p.id}`);
  }
}

test.beforeEach(async ({ page }) => {
  await purge(page);
});

async function createPage(page: Page, title = uniq("Ada"), slug?: string) {
  const r = await page.request.post("/api/pages", {
    data: { action: "page", title, slug: slug ?? title, bio: "Building things" },
  });
  expect(r.status()).toBe(201);
  return (await r.json()) as PageDetail;
}

async function addLink(
  page: Page,
  pageId: number,
  label: string,
  url: string,
  icon = "link"
) {
  return await page.request.post("/api/pages", {
    data: { action: "link", page_id: pageId, label, url, icon },
  });
}

async function detail(page: Page, id: number): Promise<PageDetail> {
  return await (await page.request.get(`/api/pages?id=${id}`)).json();
}

test.describe("Linktree Lite — unsafe URLs", () => {
  test("a javascript: URL is refused", async ({ page }) => {
    const created = await createPage(page);
    const r = await addLink(page, created.page.id, "Click me", "javascript:alert(1)");

    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/only http, https and mailto/i);
  });

  test("a data: URL is refused", async ({ page }) => {
    const created = await createPage(page);
    const r = await addLink(
      page,
      created.page.id,
      "Document",
      "data:text/html,<script>alert(1)</script>"
    );
    expect(r.status()).toBe(400);
  });

  test("a mixed-case JaVaScRiPt: is refused", async ({ page }) => {
    const created = await createPage(page);
    // a string-prefix check would miss this; the parsed protocol does not
    const r = await addLink(page, created.page.id, "Sneaky", "JaVaScRiPt:alert(1)");
    expect(r.status()).toBe(400);
  });

  test("a file: URL is refused", async ({ page }) => {
    const created = await createPage(page);
    const r = await addLink(page, created.page.id, "Local", "file:///etc/passwd");
    expect(r.status()).toBe(400);
  });

  test("a protocol-relative URL is refused", async ({ page }) => {
    const created = await createPage(page);
    // the browser supplies the scheme, which is the ambiguity we do not want
    const r = await addLink(page, created.page.id, "Bare", "//example.com/x");
    expect(r.status()).toBe(400);
  });

  test("a bare domain is accepted and becomes https", async ({ page }) => {
    const created = await createPage(page);
    const r = await addLink(page, created.page.id, "Site", "example.com/blog");
    expect(r.status()).toBe(201);
    expect((await r.json()).link.url).toBe("https://example.com/blog");
  });

  test("a mailto is accepted", async ({ page }) => {
    const created = await createPage(page);
    const r = await addLink(page, created.page.id, "Email", "mailto:ada@example.com");
    expect(r.status()).toBe(201);
  });

  test("a mailto with no address is refused", async ({ page }) => {
    const created = await createPage(page);
    const r = await addLink(page, created.page.id, "Email", "mailto:");
    expect(r.status()).toBe(400);
  });

  test("an update to a javascript: URL is refused", async ({ page }) => {
    const created = await createPage(page);
    const added = await addLink(page, created.page.id, "Safe", "https://example.com");
    const linkId = (await added.json()).link.id as number;

    const r = await page.request.patch("/api/pages", {
      data: { action: "link", id: linkId, url: "javascript:alert(1)" },
    });
    expect(r.status()).toBe(400);
  });

  test("a social link with a javascript: URL is refused", async ({ page }) => {
    const created = await createPage(page);
    const r = await page.request.post("/api/pages", {
      data: {
        action: "social",
        page_id: created.page.id,
        network: "github",
        url: "javascript:alert(1)",
      },
    });
    expect(r.status()).toBe(400);
  });
});

test.describe("Linktree Lite — the public page", () => {
  test("renders the title, bio and links", async ({ page }) => {
    const created = await createPage(page, "Ada Lovelace", "ada");
    await addLink(page, created.page.id, "My newsletter", "https://example.com/news");

    const r = await page.request.get(`/api/public/${created.page.slug}`);
    expect(r.status()).toBe(200);

    const html = await r.text();
    expect(html).toContain("Ada Lovelace");
    expect(html).toContain("My newsletter");
    expect(html).toContain("Building things");
  });

  test("every outbound link carries rel=noopener and target=_blank", async ({ page }) => {
    const created = await createPage(page, "Ada", "ada2");
    await addLink(page, created.page.id, "One", "https://example.com/1");
    await addLink(page, created.page.id, "Two", "https://example.com/2");

    const html = await (await page.request.get(`/api/public/${created.page.slug}`)).text();

    // Without rel="noopener" the opened page can read window.opener and navigate this one
    // somewhere else. This is the check that matters most for a page of outbound links.
    const anchors = html.match(/<a [^>]*class="link"[^>]*>/g) ?? [];
    expect(anchors.length).toBe(2);
    for (const anchor of anchors) {
      expect(anchor).toContain("noopener");
      expect(anchor).toContain('target="_blank"');
    }
  });

  test("a hostile title is escaped", async ({ page }) => {
    const created = await createPage(page, '<script>alert(1)</script>', "xss");
    const html = await (await page.request.get(`/api/public/${created.page.slug}`)).text();

    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  test("a hostile bio is escaped", async ({ page }) => {
    const created = await page.request.post("/api/pages", {
      data: {
        action: "page",
        title: "Escaped",
        slug: "escbio",
        bio: '<img src=x onerror=alert(1)>',
      },
    });
    const payload = await created.json();

    const html = await (
      await page.request.get(`/api/public/${payload.page.slug}`)
    ).text();

    // The escaped output still contains the WORD "onerror" -- escaping changes < > & " '
    // and nothing else. What must be absent is a live <img tag, and what must be present
    // is the escaped form.
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");

    // and prove the document has no live img element in the body at all
    const bodyMatch = /<body>([\s\S]*)<\/body>/.exec(html);
    expect(bodyMatch).toBeTruthy();
    expect(bodyMatch![1]).not.toContain("<img");
  });

  test("link clicks go through this app, not straight to the target", async ({
    page,
  }) => {
    const created = await createPage(page);
    await addLink(page, created.page.id, "Outbound", "https://example.com/target");

    const html = await (await page.request.get(`/api/public/${created.page.slug}`)).text();
    // the href points at /api/go/<id> so the click can be counted
    expect(html).toContain("/api/go/");
  });

  test("an unpublished page is not served", async ({ page }) => {
    const created = await createPage(page, "Hidden", "hidden");
    await page.request.patch("/api/pages", {
      data: { action: "page", id: created.page.id, published: false },
    });

    const r = await page.request.get(`/api/public/hidden`);
    expect(r.status()).toBe(404);
  });

  test("a missing slug is a 404", async ({ page }) => {
    const r = await page.request.get("/api/public/nosuchpage");
    expect(r.status()).toBe(404);
  });

  test("the theme changes the rendered colours", async ({ page }) => {
    const created = await createPage(page, "Themed", "themed");

    const dark = await (await page.request.get(`/api/public/themed`)).text();
    expect(dark).toContain("#0b0e13");

    await page.request.patch("/api/pages", {
      data: { action: "page", id: created.page.id, theme: "paper" },
    });

    const light = await (await page.request.get(`/api/public/themed`)).text();
    expect(light).toContain("#faf8f5");
    expect(light).not.toContain("#0b0e13");
  });
});

test.describe("Linktree Lite — click counting", () => {
  test("following the link counts the click and redirects", async ({ page }) => {
    const created = await createPage(page);
    const added = await addLink(page, created.page.id, "Go", "https://example.com/go");
    const linkId = (await added.json()).link.id as number;

    const before = await detail(page, created.page.id);
    expect(before.links[0].click_count).toBe(0);

    const r = await page.request.get(`/api/go/${linkId}`, { maxRedirects: 0 });
    // a redirect, so a visitor is actually sent onward
    expect([302, 303, 307]).toContain(r.status());

    const after = await detail(page, created.page.id);
    expect(after.links[0].click_count).toBe(1);
    expect(after.stats.total_clicks).toBe(1);
  });

  test("the redirect is 302, not 301", async ({ page }) => {
    const created = await createPage(page);
    const added = await addLink(page, created.page.id, "Go", "https://example.com/go2");
    const linkId = (await added.json()).link.id as number;

    const r = await page.request.get(`/api/go/${linkId}`, { maxRedirects: 0 });
    // A 301 is cached by the browser, so a changed target would keep sending visitors to
    // the old URL AND stop being counted.
    expect(r.status()).toBe(302);
  });

  test("repeated clicks accumulate", async ({ page }) => {
    const created = await createPage(page);
    const added = await addLink(page, created.page.id, "Go", "https://example.com/go3");
    const linkId = (await added.json()).link.id as number;

    for (let i = 0; i < 3; i++) {
      await page.request.get(`/api/go/${linkId}`, { maxRedirects: 0 });
    }

    const data = await detail(page, created.page.id);
    expect(data.links[0].click_count).toBe(3);
  });

  test("a referrer is recorded as a host only", async ({ page }) => {
    const created = await createPage(page);
    const added = await addLink(page, created.page.id, "Go", "https://example.com/go4");
    const linkId = (await added.json()).link.id as number;

    await page.request.get(`/api/go/${linkId}`, {
      maxRedirects: 0,
      headers: { referer: "https://news.ycombinator.com/item?id=123&token=secret" },
    });

    const data = await detail(page, created.page.id);
    // storing only the host keeps third-party query strings (which can carry tokens) out
    // of the analytics table
    expect(data.stats.referrers[0].referrer).toBe("news.ycombinator.com");
    expect(JSON.stringify(data.stats)).not.toContain("token=secret");
  });

  test("a missing link id is a 404", async ({ page }) => {
    const r = await page.request.get("/api/go/999999", { maxRedirects: 0 });
    expect(r.status()).toBe(404);
  });

  test("a relative link id is refused", async ({ page }) => {
    const r = await page.request.get("/api/go/notanumber", { maxRedirects: 0 });
    expect(r.status()).toBe(400);
  });
});

test.describe("Linktree Lite — management", () => {
  test("slugs are unique", async ({ page }) => {
    const first = await createPage(page, "Same", "same");
    const second = await createPage(page, "Same", "same");

    expect(first.page.slug).toBe("same");
    expect(second.page.slug).toBe("same-2");
  });

  test("a title is required", async ({ page }) => {
    const r = await page.request.post("/api/pages", {
      data: { action: "page", title: "  " },
    });
    expect(r.status()).toBe(400);
  });

  test("links can be reordered", async ({ page }) => {
    const created = await createPage(page);
    const a = await addLink(page, created.page.id, "A", "https://example.com/a");
    const b = await addLink(page, created.page.id, "B", "https://example.com/b");

    const idA = (await a.json()).link.id as number;
    const idB = (await b.json()).link.id as number;

    await page.request.patch("/api/pages", {
      data: { action: "reorder", page_id: created.page.id, order: [idB, idA] },
    });

    const data = await detail(page, created.page.id);
    expect(data.links.map((l) => l.label)).toEqual(["B", "A"]);
  });

  test("an unknown network is refused", async ({ page }) => {
    const created = await createPage(page);
    const r = await page.request.post("/api/pages", {
      data: {
        action: "social",
        page_id: created.page.id,
        network: "myspace",
        url: "https://example.com",
      },
    });
    expect(r.status()).toBe(400);
  });

  test("deleting a page removes its links", async ({ page }) => {
    const created = await createPage(page);
    await addLink(page, created.page.id, "Doomed", "https://example.com/d");

    const del = await page.request.delete(
      `/api/pages?kind=page&id=${created.page.id}`
    );
    expect(del.status()).toBe(200);

    const gone = await page.request.get(`/api/pages?id=${created.page.id}`);
    expect(gone.status()).toBe(404);
  });

  test("listing without an id returns the list", async ({ page }) => {
    await createPage(page);
    // Number(null) === 0 would take the detail branch
    const r = await page.request.get("/api/pages");
    expect(r.status()).toBe(200);
    const data = await r.json();
    expect(Array.isArray(data.pages)).toBe(true);
  });

  test("an unknown action is refused", async ({ page }) => {
    const r = await page.request.post("/api/pages", { data: { action: "nonsense" } });
    expect(r.status()).toBe(400);
  });
});

test.describe("Linktree Lite — UI", () => {
  test("adds a link through the UI", async ({ page }) => {
    const created = await createPage(page, uniq("UI"), uniq("ui"));

    await page.goto(`/?page=${created.page.id}`);
    await page.getByTestId("add-link-toggle").click();
    await page.getByTestId("link-label").fill("Read my blog");
    await page.getByTestId("link-url").fill("https://example.com/blog");
    await page.getByTestId("save-link").click();

    await expect(page.getByTestId("link-list")).toContainText("Read my blog", {
      timeout: 20000,
    });
  });

  test("a javascript: URL is refused in the UI with a readable message", async ({
    page,
  }) => {
    const created = await createPage(page, uniq("UI2"), uniq("ui2"));

    await page.goto(`/?page=${created.page.id}`);
    await page.getByTestId("add-link-toggle").click();
    await page.getByTestId("link-label").fill("Bad");
    await page.getByTestId("link-url").fill("javascript:alert(1)");
    await page.getByTestId("save-link").click();

    await expect(page.getByTestId("error-banner")).toContainText(
      "only http, https and mailto",
      { timeout: 20000 }
    );
  });

  test("the public page renders in a browser", async ({ page }) => {
    const created = await createPage(page, "Ada Lovelace", uniq("pub"));
    await addLink(page, created.page.id, "Notes", "https://example.com/notes");

    await page.goto(`/api/public/${created.page.slug}`);
    await expect(page.locator("h1")).toHaveText("Ada Lovelace");
    await expect(page.locator(".link")).toContainText("Notes");
  });

  test("captures screenshots", async ({ page }) => {
    const created = await page.request.post("/api/pages", {
      data: {
        action: "page",
        title: "Ada Lovelace",
        slug: "ada",
        bio: "Mathematician. Writing about computation, notes and the Analytical Engine.",
      },
    });
    const payload = (await created.json()) as PageDetail;
    const pageId = payload.page.id;

    const links = [
      { label: "Notes on the Analytical Engine", url: "https://example.com/notes", icon: "book" },
      { label: "Newsletter — monthly", url: "https://example.com/newsletter", icon: "mail" },
      { label: "Open source projects", url: "https://github.com/ada", icon: "github" },
      { label: "Talks and recordings", url: "https://example.com/talks", icon: "youtube" },
      { label: "Reading list", url: "https://example.com/reading", icon: "rss" },
    ];

    for (const link of links) {
      await addLink(page, pageId, link.label, link.url, link.icon);
    }

    for (const network of ["github", "twitter", "linkedin"]) {
      await page.request.post("/api/pages", {
        data: {
          action: "social",
          page_id: pageId,
          network,
          url: `https://${network}.com/ada`,
        },
      });
    }

    // clicks, so the analytics panel is not empty
    const data = await detail(page, pageId);
    for (const link of data.links.slice(0, 3)) {
      await page.request.get(`/api/go/${link.id}`, {
        maxRedirects: 0,
        headers: { referer: "https://news.ycombinator.com/item?id=1" },
      });
    }
    await page.request.get(`/api/go/${data.links[1].id}`, {
      maxRedirects: 0,
      headers: { referer: "https://twitter.com/ada" },
    });

    await page.goto(`/?page=${pageId}`);
    await expect(page.getByTestId("link-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: the public page itself, which is the actual product
    await page.goto(`/api/public/ada`);
    await expect(page.locator("h1")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
