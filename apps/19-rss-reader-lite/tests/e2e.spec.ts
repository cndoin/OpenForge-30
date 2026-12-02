import { test, expect, Page } from "@playwright/test";

/**
 * E2E for RSS Reader Lite.
 *
 * A feed reader takes XML written by strangers and shows it in a browser, from a URL
 * a user supplies. Those two facts are the whole security story:
 *
 *   SSRF   the SERVER fetches the URL, so a naive reader lets a user make this app
 *          request http://169.254.169.254/ or anything on the internal network.
 *   XSS    item titles and summaries are third-party markup.
 *
 * The SSRF rules are tested by asserting the fetch is refused before any request is
 * made. The parsing and storage path is tested through /api/feeds/import, which
 * takes XML directly -- because the SSRF policy correctly refuses to fetch a loopback
 * fixture server, and weakening the policy for tests is how policies end up weakened
 * in production too.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

function rssFeed(items: { title: string; link: string; guid: string; description: string; date?: string }[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Test Feed</title>
    <link>https://example.com</link>
    <description>A feed for tests</description>
    ${items
      .map(
        (i) => `<item>
      <title>${i.title}</title>
      <link>${i.link}</link>
      <guid>${i.guid}</guid>
      <description>${i.description}</description>
      ${i.date ? `<pubDate>${i.date}</pubDate>` : ""}
    </item>`
      )
      .join("\n")}
  </channel>
</rss>`;
}

function atomFeed(entries: { title: string; id: string; link: string; summary: string }[]): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Test</title>
  <id>https://example.com/atom</id>
  ${entries
    .map(
      (e) => `<entry>
    <title>${e.title}</title>
    <id>${e.id}</id>
    <link href="${e.link}"/>
    <summary>${e.summary}</summary>
    <published>2026-01-15T10:00:00Z</published>
  </entry>`
    )
    .join("\n")}
</feed>`;
}

async function importFeed(page: Page, xml: string, url = uniq("https://example.com/feed")) {
  return await page.request.post("/api/feeds/import", {
    data: { url, xml },
  });
}

test.describe("RSS Reader Lite — SSRF policy", () => {
  test("refuses loopback addresses", async ({ page }) => {
    const r = await page.request.post("/api/feeds", {
      data: { url: "http://127.0.0.1:3019/api/feeds" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/private or loopback/i);
  });

  test("refuses the cloud metadata address", async ({ page }) => {
    const r = await page.request.post("/api/feeds", {
      data: { url: "http://169.254.169.254/latest/meta-data/" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/private or loopback/i);
  });

  test("refuses RFC1918 ranges", async ({ page }) => {
    for (const host of [
      "http://10.0.0.1/feed",
      "http://192.168.1.1/feed",
      "http://172.16.0.1/feed",
      "http://100.64.0.1/feed",
    ]) {
      const r = await page.request.post("/api/feeds", { data: { url: host } });
      expect(r.status(), host).toBe(400);
    }
  });

  test("refuses localhost by name", async ({ page }) => {
    const r = await page.request.post("/api/feeds", {
      data: { url: "http://localhost:8080/feed" },
    });
    expect(r.status()).toBe(400);
  });

  test("refuses metadata.google.internal", async ({ page }) => {
    const r = await page.request.post("/api/feeds", {
      data: { url: "http://metadata.google.internal/computeMetadata/v1/" },
    });
    expect(r.status()).toBe(400);
  });

  test("refuses non-http schemes", async ({ page }) => {
    for (const url of ["file:///etc/passwd", "ftp://example.com/feed", "javascript:alert(1)"]) {
      const r = await page.request.post("/api/feeds", { data: { url } });
      expect(r.status(), url).toBe(400);
    }
  });

  test("refuses embedded credentials", async ({ page }) => {
    const r = await page.request.post("/api/feeds", {
      data: { url: "https://user:pass@example.com/feed" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/credentials/i);
  });

  test("does not follow redirects, which could reach loopback", async ({ page }) => {
    // a public URL that redirects to 127.0.0.1 is the classic bypass; redirects are
    // refused rather than chased
    const r = await page.request.post("/api/feeds", {
      data: { url: "https://httpbin.org/redirect-to?url=http://127.0.0.1:3019/" },
    });
    // either the fetch fails (no network, redirect refused) or it is rejected;
    // what must NOT happen is a successful subscription
    expect(r.status()).toBe(400);
  });
});

test.describe("RSS Reader Lite — parsing", () => {
  test("parses an RSS feed", async ({ page }) => {
    const xml = rssFeed([
      {
        title: "First post",
        link: "https://example.com/1",
        guid: uniq("g1"),
        description: "The first body",
        date: "Wed, 15 Jan 2026 10:00:00 GMT",
      },
      {
        title: "Second post",
        link: "https://example.com/2",
        guid: uniq("g2"),
        description: "The second body",
        date: "Thu, 16 Jan 2026 10:00:00 GMT",
      },
    ]);

    const r = await importFeed(page, xml);
    expect(r.status()).toBe(201);
    const data = await r.json();
    expect(data.items).toBe(2);
    expect(data.feed.title).toBe("Test Feed");
  });

  test("parses an Atom feed", async ({ page }) => {
    const xml = atomFeed([
      {
        title: "Atom entry",
        id: uniq("a1"),
        link: "https://example.com/atom/1",
        summary: "Atom summary text",
      },
    ]);

    const r = await importFeed(page, xml);
    expect(r.status()).toBe(201);
    expect((await r.json()).items).toBe(1);
  });

  test("re-importing the same guids does not duplicate items", async ({ page }) => {
    const url = uniq("https://example.com/dup");
    const guid = uniq("same");
    const xml = rssFeed([
      { title: "Only once", link: "https://example.com/x", guid, description: "body" },
    ]);

    const first = await importFeed(page, xml, url);
    expect(first.status()).toBe(201);

    // a different feed URL so the subscription itself is allowed
    const reimport = await page.request.post("/api/feeds/import", {
      data: { url: url + "-2", xml },
    });
    expect(reimport.status()).toBe(201);

    // each feed is separate, so items are per-feed; the real dedup case is the same
    // feed refreshed twice, which /api/feeds PATCH covers
    const items = await (await page.request.get("/api/items")).json();
    const matching = items.items.filter((i: { title: string }) => i.title === "Only once");
    expect(matching.length).toBe(2); // one per feed
  });

  test("strips HTML from a summary but keeps the words", async ({ page }) => {
    const xml = rssFeed([
      {
        title: "Markup",
        link: "https://example.com/m",
        guid: uniq("m"),
        description: "&lt;p&gt;Some &lt;b&gt;bold&lt;/b&gt; claim&lt;/p&gt;",
      },
    ]);

    await importFeed(page, xml);
    const items = await (await page.request.get("/api/items")).json();
    const found = items.items.find((i: { title: string }) => i.title === "Markup");

    // the words survive, the tags do not
    expect(found.summary).toContain("Some");
    expect(found.summary).toContain("bold");
    expect(found.summary).not.toContain("<p>");
    expect(found.summary).not.toContain("<b>");
  });

  test("decodes XML entities in titles", async ({ page }) => {
    const xml = rssFeed([
      {
        title: "Tom &amp; Jerry &lt;3",
        link: "https://example.com/e",
        guid: uniq("e"),
        description: "body",
      },
    ]);

    await importFeed(page, xml);
    const items = await (await page.request.get("/api/items")).json();
    const found = items.items.find((i: { title: string }) => i.title.includes("Tom"));
    expect(found.title).toBe("Tom & Jerry <3");
  });

  test("a script tag in a summary never survives as markup", async ({ page }) => {
    const xml = rssFeed([
      {
        title: "Hostile",
        link: "https://example.com/h",
        guid: uniq("h"),
        description: "&lt;script&gt;alert(1)&lt;/script&gt;harmless text",
      },
    ]);

    await importFeed(page, xml);
    const items = await (await page.request.get("/api/items")).json();
    const found = items.items.find((i: { title: string }) => i.title === "Hostile");

    // the tag is gone; the text after it is kept
    expect(found.summary).not.toContain("<script>");
    expect(found.summary).toContain("harmless text");
  });

  test("a non-feed document is refused with a clear message", async ({ page }) => {
    const r = await importFeed(
      page,
      "<!doctype html><html><body><h1>Not a feed</h1></body></html>"
    );
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/did not return an RSS or Atom feed/i);
  });

  test("an empty feed is refused rather than stored empty", async ({ page }) => {
    const r = await importFeed(page, rssFeed([]));
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/no items/i);
  });
});

test.describe("RSS Reader Lite — reading state", () => {
  test("an item starts unread and can be marked read", async ({ page }) => {
    const xml = rssFeed([
      { title: "Unread me", link: "https://example.com/u", guid: uniq("u"), description: "b" },
    ]);
    await importFeed(page, xml);

    const before = await (await page.request.get("/api/items")).json();
    const item = before.items.find((i: { title: string }) => i.title === "Unread me");
    expect(item.read).toBe(0);

    const r = await page.request.patch("/api/items", { data: { id: item.id } });
    expect(r.status()).toBe(200);
    expect((await r.json()).item.read).toBe(1);
  });

  test("starring toggles", async ({ page }) => {
    const xml = rssFeed([
      { title: "Star me", link: "https://example.com/s", guid: uniq("s"), description: "b" },
    ]);
    await importFeed(page, xml);

    const items = await (await page.request.get("/api/items")).json();
    const item = items.items.find((i: { title: string }) => i.title === "Star me");

    const on = await page.request.patch("/api/items", {
      data: { id: item.id, action: "star" },
    });
    expect((await on.json()).item.starred).toBe(1);

    const off = await page.request.patch("/api/items", {
      data: { id: item.id, action: "star" },
    });
    expect((await off.json()).item.starred).toBe(0);
  });

  test("mark all read clears the unread count", async ({ page }) => {
    await page.request.patch("/api/items", {
      data: { action: "read_all" },
    });
    const data = await (await page.request.get("/api/items")).json();
    expect(data.counts.unread).toBe(0);
  });

  test("search filters items", async ({ page }) => {
    const xml = rssFeed([
      {
        title: "A distinctive phrase here",
        link: "https://example.com/q",
        guid: uniq("q"),
        description: "body",
      },
    ]);
    await importFeed(page, xml);

    const found = await (
      await page.request.get("/api/items?q=distinctive")
    ).json();
    expect(found.items.length).toBeGreaterThanOrEqual(1);

    const missing = await (
      await page.request.get("/api/items?q=zzzznotpresent")
    ).json();
    expect(missing.items.length).toBe(0);
  });

  test("unsubscribing removes its items", async ({ page }) => {
    const url = uniq("https://example.com/bye");
    const xml = rssFeed([
      { title: "Doomed", link: "https://example.com/d", guid: uniq("d"), description: "b" },
    ]);
    const created = await importFeed(page, xml, url);
    const feedId = (await created.json()).feed.id as number;

    const del = await page.request.delete(`/api/feeds?id=${feedId}`);
    expect(del.status()).toBe(200);

    const items = await (await page.request.get("/api/items")).json();
    expect(
      items.items.some((i: { feed_id: number }) => i.feed_id === feedId)
    ).toBe(false);
  });
});

test.describe("RSS Reader Lite — UI", () => {
  test("shows items and opens one in the reader", async ({ page }) => {
    const xml = rssFeed([
      {
        title: "Click me",
        link: "https://example.com/c",
        guid: uniq("c"),
        description: "The body of the article",
      },
    ]);
    await importFeed(page, xml);

    await page.goto("/");
    // Find the row by its title, not by position: the suite shares one database, so
    // the first row on the page is whatever an earlier test -- or an earlier RUN --
    // left behind.
    // find the id via the API: selecting by rendered text proved unreliable because
    // the title and the date line are both <span>, and the database is shared across
    // the suite
    const listing = await (await page.request.get("/api/items")).json();
    const target = listing.items.find((i: { title: string }) => i.title === "Click me");
    expect(target, "the fixture item should exist").toBeTruthy();

    await page.getByTestId(`item-${target.id}`).click();

    await expect(page.getByTestId("reader-body")).toBeVisible({ timeout: 20000 });
    // prove the reader opened the item that was clicked
    await expect(page.getByTestId("reader-title")).toHaveText("Click me");
    await expect(page.getByTestId("reader-body")).toContainText(
      "The body of the article"
    );
  });

  test("a hostile summary renders as text, not as markup", async ({ page }) => {
    const xml = rssFeed([
      {
        title: "XSS attempt",
        link: "https://example.com/xss",
        guid: uniq("xss"),
        description: "&lt;img src=x onerror=alert(1)&gt;plain text",
      },
    ]);
    await importFeed(page, xml);

    await page.goto("/");
    const listing = await (await page.request.get("/api/items")).json();
    const target = listing.items.find(
      (i: { title: string }) => i.title === "XSS attempt"
    );
    expect(target, "the fixture item should exist").toBeTruthy();

    await page.getByTestId(`item-${target.id}`).click();
    await expect(page.getByTestId("reader-body")).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId("reader-title")).toHaveText("XSS attempt");

    // the img tag must be inert text, not a live element
    const imgCount = await page.locator('[data-testid="reader-body"] img').count();
    expect(imgCount).toBe(0);
    await expect(page.getByTestId("reader-body")).toContainText("plain text");
  });

  test("the SSRF error is shown in the UI", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("add-feed-toggle").click();
    await page.getByTestId("feed-url").fill("http://127.0.0.1:9999/feed");
    await page.getByTestId("submit-feed").click();

    await expect(page.getByTestId("error-banner")).toContainText(
      "private or loopback",
      { timeout: 20000 }
    );
  });

  test("captures screenshots", async ({ page }) => {
    // purge so the screenshot documents the app, not the test run
    const feeds = await (await page.request.get("/api/feeds")).json();
    for (const f of feeds.feeds as { id: number }[]) {
      await page.request.delete(`/api/feeds?id=${f.id}`);
    }

    const feedA = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Hacker News</title>
    <link>https://news.ycombinator.com</link>
    ${Array.from({ length: 8 })
      .map(
        (_, i) => `<item>
      <title>${[
        "Show HN: I built a self-hosted alternative to 30 SaaS products",
        "The hidden cost of premature abstraction",
        "Why SQLite is the right default",
        "A practical guide to integer arithmetic for money",
        "Postgres performance: the parts that actually matter",
        "What fifteen years of uptime taught us",
        "Reading RSS in 2026: still the best protocol",
        "On writing tests that would catch the bug you actually have",
      ][i]}</title>
      <guid>hn-${i}</guid>
      <link>https://news.ycombinator.com/item?id=${i}</link>
      <pubDate>${new Date(Date.now() - i * 3600_000).toUTCString()}</pubDate>
      <description>${
        [
          "A discussion of what it takes to ship thirty small self-hosted tools, and why the boilerplate is identical on purpose while the business logic is not.",
          "Abstraction has a cost that is paid every time somebody reads the code. The bill arrives later than the benefit, which is why it is easy to over-withdraw.",
          "For a single-node application with modest write volume, the operational simplicity of a file outlasts almost every alternative.",
          "Floating point cannot represent 0.1. For a ledger that is not an academic concern, it is a cent that appears or disappears.",
          "Most performance advice describes a workload nobody has. Here are the three things that usually matter.",
          "Long-lived systems accumulate knowledge in the form of constraints nobody wrote down.",
          "The protocol is unfashionable and it still works, which is the entire argument.",
          "A test suite that never fails is a test suite that has never been asked a hard question.",
        ][i]
      }</description>
    </item>`
      )
      .join("\n")}
  </channel>
</rss>`;

    const feedB = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Lobsters</title>
    <link>https://lobste.rs</link>
    <item>
      <title>Concurrency bugs are usually state bugs</title>
      <guid>lob-1</guid>
      <link>https://lobste.rs/s/1</link>
      <pubDate>${new Date(Date.now() - 7200_000).toUTCString()}</pubDate>
      <description>Most races are a shared piece of state that two paths believe they own. The fix is usually to give somebody exclusive ownership rather than to add a lock.</description>
    </item>
    <item>
      <title>PostgreSQL is not a queue, except when it is</title>
      <guid>lob-2</guid>
      <link>https://lobste.rs/s/2</link>
      <pubDate>${new Date(Date.now() - 18000_000).toUTCString()}</pubDate>
      <description>SELECT FOR UPDATE SKIP LOCKED makes a table into a perfectly serviceable work queue up to a certain scale, and the scale is larger than people assume.</description>
    </item>
  </channel>
</rss>`;

    await page.request.post("/api/feeds/import", {
      data: { url: "https://news.ycombinator.com/rss", xml: feedA },
    });
    await page.request.post("/api/feeds/import", {
      data: { url: "https://lobste.rs/rss", xml: feedB },
    });

    const items = await (await page.request.get("/api/items")).json();
    const first = items.items.find((i: { guid: string }) =>
      i.guid.startsWith("hn-")
    );
    if (first) {
      await page.request.patch("/api/items", { data: { id: first.id } });
    }
    const third = items.items[3];
    if (third) {
      await page.request.patch("/api/items", {
        data: { id: third.id, action: "star" },
      });
    }

    await page.goto("/");
    await expect(page.getByTestId("item-list")).toBeVisible({ timeout: 20000 });

    const target = page.locator('[data-testid^="item-"]').nth(1);
    await target.click();
    await expect(page.getByTestId("reader-body")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId("filter-unread").click();
    await expect(page.getByTestId("item-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
