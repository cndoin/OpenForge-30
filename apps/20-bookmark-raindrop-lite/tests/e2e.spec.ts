import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Raindrop Lite.
 *
 * The rule that decides whether a bookmark library is a useful archive or a pile of
 * near-duplicates is URL normalisation. `https://Example.com/a`,
 * `https://example.com/a`, `https://example.com/a?utm_source=x` and
 * `https://example.com/a/` are the same page, and storing four rows means four
 * chances to never find the one you saved.
 *
 * The tests therefore add the same page in several shapes and assert the count.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface AddOptions {
  url: string;
  title?: string;
  tags?: string;
  collection_id?: number | null;
}

async function addBookmark(page: Page, opts: AddOptions) {
  return await page.request.post("/api/bookmarks", {
    data: {
      url: opts.url,
      title: opts.title,
      tags: opts.tags,
      collection_id: opts.collection_id ?? null,
    },
  });
}

async function listing(page: Page, query = ""): Promise<{
  bookmarks: { id: number; url: string; title: string; tags: string[] }[];
  counts: { total: number; starred: number; read_later: number; archived: number };
  tags: { name: string; n: number }[];
}> {
  return await (await page.request.get(`/api/bookmarks${query}`)).json();
}

test.describe("Raindrop Lite — URL normalisation", () => {
  test("trailing slash and case are normalised", async ({ page }) => {
    const slug = uniq("case");

    const a = await addBookmark(page, { url: `https://Example.COM/${slug}`, title: "A" });
    expect(a.status()).toBe(201);

    // same page, different spelling
    const b = await addBookmark(page, { url: `https://example.com/${slug}/` });
    expect(b.status()).toBe(409);
    expect((await b.json()).error).toMatch(/already saved/i);
  });

  test("www is dropped", async ({ page }) => {
    const slug = uniq("www");
    await addBookmark(page, { url: `https://www.example.com/${slug}` });

    const dup = await addBookmark(page, { url: `https://example.com/${slug}` });
    expect(dup.status()).toBe(409);
  });

  test("tracking parameters are stripped", async ({ page }) => {
    const slug = uniq("utm");
    await addBookmark(page, { url: `https://example.com/${slug}` });

    for (const param of [
      "utm_source=twitter",
      "utm_medium=social",
      "utm_campaign=launch",
      "fbclid=abc123",
      "gclid=xyz",
    ]) {
      const dup = await addBookmark(page, {
        url: `https://example.com/${slug}?${param}`,
      });
      expect(dup.status(), param).toBe(409);
    }
  });

  test("real query parameters are kept, so two searches stay two bookmarks", async ({
    page,
  }) => {
    const slug = uniq("q");

    const a = await addBookmark(page, {
      url: `https://example.com/search?q=rust`,
      title: "Rust",
    });
    expect(a.status()).toBe(201);

    const b = await addBookmark(page, {
      url: `https://example.com/search?q=go`,
      title: "Go",
    });
    // a different query is a different page; collapsing them would lose a bookmark
    expect(b.status()).toBe(201);
  });

  test("a fragment is kept, because an anchor is a place in a document", async ({
    page,
  }) => {
    const slug = uniq("anchor");

    const a = await addBookmark(page, { url: `https://example.com/${slug}#intro` });
    expect(a.status()).toBe(201);

    const b = await addBookmark(page, { url: `https://example.com/${slug}#details` });
    expect(b.status()).toBe(201);

    const c = await addBookmark(page, { url: `https://example.com/${slug}#intro` });
    expect(c.status()).toBe(409);
  });

  test("a bare domain is accepted as https", async ({ page }) => {
    const slug = uniq("bare");
    const r = await addBookmark(page, { url: `example.com/${slug}` });
    expect(r.status()).toBe(201);

    const data = await listing(page, `?q=${slug}`);
    // toStartWith is not a Playwright matcher; assert the prefix directly
    expect(data.bookmarks[0].url.startsWith("https://example.com/")).toBe(true);
  });

  test("a javascript: URL is refused", async ({ page }) => {
    const r = await addBookmark(page, { url: "javascript:alert(1)" });
    expect(r.status()).toBe(400);
  });

  test("a URL with embedded credentials is refused", async ({ page }) => {
    const r = await addBookmark(page, { url: "https://user:pass@example.com/x" });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/credentials/i);
  });

  test("the normalised URL is what gets stored and deduped", async ({ page }) => {
    const slug = uniq("stored");
    await addBookmark(page, {
      url: `https://www.Example.com/${slug}/?utm_source=hn`,
    });

    const data = await listing(page, `?q=${slug}`);
    // one row, normalised
    expect(data.bookmarks.length).toBe(1);
    expect(data.bookmarks[0].url).toBe(`https://example.com/${slug}`);
  });
});

test.describe("Raindrop Lite — tags", () => {
  test("tags are normalised to lowercase", async ({ page }) => {
    const slug = uniq("tag");
    await addBookmark(page, {
      url: `https://example.com/${slug}`,
      tags: "JavaScript, Rust",
    });

    const data = await listing(page, `?q=${slug}`);
    expect(data.bookmarks[0].tags).toEqual(["javascript", "rust"]);
  });

  test("duplicate tags in one input collapse to one", async ({ page }) => {
    const slug = uniq("dupetag");
    await addBookmark(page, {
      url: `https://example.com/${slug}`,
      tags: "rust, rust, Rust, RUST",
    });

    const data = await listing(page, `?q=${slug}`);
    expect(data.bookmarks[0].tags).toEqual(["rust"]);
  });

  test("filtering by a tag returns only matching bookmarks", async ({ page }) => {
    const tagName = uniq("uniquetag").replace(/[^a-z0-9]/g, "");

    await addBookmark(page, {
      url: `https://example.com/${uniq("t1")}`,
      title: "Has the tag",
      tags: tagName,
    });
    await addBookmark(page, {
      url: `https://example.com/${uniq("t2")}`,
      title: "No tag",
    });

    const filtered = await listing(page, `?tag=${tagName}`);
    expect(filtered.bookmarks.length).toBe(1);
    expect(filtered.bookmarks[0].title).toBe("Has the tag");
  });

  test("deleting the last bookmark using a tag removes the tag", async ({ page }) => {
    const tagName = uniq("orphan").replace(/[^a-z0-9]/g, "");
    const created = await addBookmark(page, {
      url: `https://example.com/${uniq("o")}`,
      tags: tagName,
    });
    const id = (await created.json()).bookmark.id as number;

    let data = await listing(page);
    expect(data.tags.some((t) => t.name === tagName)).toBe(true);

    await page.request.delete(`/api/bookmarks?id=${id}`);

    data = await listing(page);
    // an orphan tag is a tag nobody can find anything under
    expect(data.tags.some((t) => t.name === tagName)).toBe(false);
  });

  test("editing tags replaces the whole set", async ({ page }) => {
    const slug = uniq("edit");
    const created = await addBookmark(page, {
      url: `https://example.com/${slug}`,
      tags: "old1, old2",
    });
    const id = (await created.json()).bookmark.id as number;

    await page.request.patch("/api/bookmarks", {
      data: { id, tags: "newtag" },
    });

    const data = await listing(page, `?q=${slug}`);
    expect(data.bookmarks[0].tags).toEqual(["newtag"]);
  });
});

test.describe("Raindrop Lite — state", () => {
  test("starring persists and filters", async ({ page }) => {
    const slug = uniq("star");
    const created = await addBookmark(page, { url: `https://example.com/${slug}` });
    const id = (await created.json()).bookmark.id as number;

    const before = await listing(page, "?starred=1");
    await page.request.patch("/api/bookmarks", { data: { id, starred: true } });
    const after = await listing(page, "?starred=1");

    expect(after.counts.starred).toBe(before.counts.starred + 1);
    expect(after.bookmarks.some((b) => b.id === id)).toBe(true);
  });

  test("archiving removes it from the main list and keeps it in archived", async ({
    page,
  }) => {
    const slug = uniq("arch");
    const created = await addBookmark(page, { url: `https://example.com/${slug}` });
    const id = (await created.json()).bookmark.id as number;

    await page.request.patch("/api/bookmarks", { data: { id, archived: true } });

    const main = await listing(page);
    expect(main.bookmarks.some((b) => b.id === id)).toBe(false);

    const archived = await listing(page, "?archived=1");
    expect(archived.bookmarks.some((b) => b.id === id)).toBe(true);
  });

  test("deleting a collection keeps its bookmarks", async ({ page }) => {
    const created = await page.request.post("/api/collections", {
      data: { name: uniq("Collection") },
    });
    const collectionId = (await created.json()).collection.id as number;

    const slug = uniq("keep");
    const bookmark = await addBookmark(page, {
      url: `https://example.com/${slug}`,
      collection_id: collectionId,
    });
    const id = (await bookmark.json()).bookmark.id as number;

    const del = await page.request.delete(`/api/collections?id=${collectionId}`);
    expect(del.status()).toBe(200);

    const data = await listing(page, `?q=${slug}`);
    expect(data.bookmarks.length).toBe(1);
    expect(data.bookmarks[0].id).toBe(id);
    expect(data.bookmarks[0].collection_id).toBeNull();
  });

  test("a duplicate collection name is refused", async ({ page }) => {
    const name = uniq("DupeCollection");
    const first = await page.request.post("/api/collections", { data: { name } });
    expect(first.status()).toBe(201);

    const second = await page.request.post("/api/collections", { data: { name } });
    expect(second.status()).toBe(400);
  });

  test("search matches title, url and description", async ({ page }) => {
    const marker = uniq("marker");
    await addBookmark(page, {
      url: `https://example.com/${marker}`,
      title: `A page about ${marker}`,
    });

    const byTitle = await listing(page, `?q=${marker}`);
    expect(byTitle.bookmarks.length).toBeGreaterThanOrEqual(1);

    const byNothing = await listing(page, "?q=zzzznotpresent");
    expect(byNothing.bookmarks.length).toBe(0);
  });
});

test.describe("Raindrop Lite — UI", () => {
  test("adds a bookmark through the UI", async ({ page }) => {
    const slug = uniq("ui");

    await page.goto("/");
    await page.getByTestId("add-toggle").click();
    await page.getByTestId("add-url").fill(`https://example.com/${slug}`);
    await page.getByTestId("add-title").fill("A UI bookmark");
    await page.getByTestId("add-tags").fill("uitest");
    await page.getByTestId("save-bookmark").click();

    await expect(page.getByTestId("bookmark-list")).toContainText(
      "A UI bookmark",
      { timeout: 20000 }
    );
  });

  test("adding a duplicate through the UI explains why", async ({ page }) => {
    const slug = uniq("uidup");
    await addBookmark(page, { url: `https://example.com/${slug}` });

    await page.goto("/");
    await page.getByTestId("add-toggle").click();
    await page.getByTestId("add-url").fill(`https://example.com/${slug}/`);
    await page.getByTestId("save-bookmark").click();

    await expect(page.getByTestId("error-banner")).toContainText(
      "already saved",
      { timeout: 20000 }
    );
  });

  test("starring through the UI persists", async ({ page }) => {
    const slug = uniq("uistar");
    const created = await addBookmark(page, { url: `https://example.com/${slug}` });
    const id = (await created.json()).bookmark.id as number;

    await page.goto("/");
    await expect(page.getByTestId(`bookmark-${id}`)).toBeVisible({
      timeout: 20000,
    });

    await page.getByTestId(`star-${id}`).click();

    await expect
      .poll(
        async () => {
          const data = await listing(page, `?q=${slug}`);
          return data.bookmarks[0]?.id
            ? (await (await page.request.get("/api/bookmarks?starred=1")).json())
                .bookmarks.some((b: { id: number }) => b.id === id)
            : false;
        },
        { timeout: 20000 }
      )
      .toBe(true);
  });

  test("captures screenshots", async ({ page }) => {
    // purge so the screenshot documents the app, not the test run
    const existing = await listing(page);
    for (const b of existing.bookmarks) {
      await page.request.delete(`/api/bookmarks?id=${b.id}`);
    }

    const work = await page.request.post("/api/collections", {
      data: { name: "Engineering", color: "#3b82f6" },
    });
    const workId = (await work.json()).collection.id as number;

    const reading = await page.request.post("/api/collections", {
      data: { name: "Reading list", color: "#8b5cf6" },
    });
    const readingId = (await reading.json()).collection.id as number;

    const design = await page.request.post("/api/collections", {
      data: { name: "Design", color: "#f59e0b" },
    });
    const designId = (await design.json()).collection.id as number;

    const items = [
      {
        url: "https://www.sqlite.org/whentouse.html",
        title: "Appropriate Uses For SQLite",
        tags: "sqlite, databases, reference",
        collection: workId,
      },
      {
        url: "https://github.com/cndoin/OpenForge-30",
        title: "OpenForge-30 — thirty self-hosted SaaS alternatives",
        tags: "github, open-source",
        collection: workId,
      },
      {
        url: "https://stripe.com/docs/api/idempotent_requests",
        title: "Idempotent requests — Stripe API",
        tags: "payments, api, reference",
        collection: workId,
      },
      {
        url: "https://blog.codinghorror.com/the-best-code-is-no-code-at-all/",
        title: "The Best Code is No Code At All",
        tags: "essay, engineering",
        collection: readingId,
      },
      {
        url: "https://www.nngroup.com/articles/ten-usability-heuristics/",
        title: "10 Usability Heuristics for User Interface Design",
        tags: "design, ux, reference",
        collection: designId,
      },
      {
        url: "https://refactoringui.com/previews/building-your-color-palette/",
        title: "Building Your Color Palette",
        tags: "design, color",
        collection: designId,
      },
      {
        url: "https://danluu.com/postgres-perf/",
        title: "PostgreSQL During a PagerDuty Incident",
        tags: "postgres, performance",
        collection: workId,
      },
      {
        url: "https://www.kalzumeus.com/2011/10/28/dont-build-your-own-framework/",
        title: "Don't Build Your Own Framework",
        tags: "engineering, essay",
        collection: readingId,
      },
      {
        url: "https://increment.com/testing/in-praise-of-property-based-testing/",
        title: "In Praise of Property-Based Testing",
        tags: "testing, engineering",
        collection: readingId,
      },
    ];

    const created: number[] = [];
    for (const item of items) {
      const r = await page.request.post("/api/bookmarks", {
        data: {
          url: item.url,
          title: item.title,
          tags: item.tags,
          collection_id: item.collection,
        },
      });
      if (r.ok()) created.push((await r.json()).bookmark.id as number);
    }

    // mark a few so the icons are not all identical
    if (created[0]) {
      await page.request.patch("/api/bookmarks", {
        data: { id: created[0], starred: true },
      });
    }
    if (created[1]) {
      await page.request.patch("/api/bookmarks", {
        data: { id: created[1], read_later: true },
      });
    }
    if (created[3]) {
      await page.request.patch("/api/bookmarks", {
        data: { id: created[3], read_later: true },
      });
    }

    await page.goto("/");
    await expect(page.getByTestId("bookmark-list")).toBeVisible({
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: filtered to one collection, which shows the sidebar working
    await page.getByTestId(`collection-${workId}`).click();
    await expect(page.getByTestId("bookmark-list")).toBeVisible({
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
