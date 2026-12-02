import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Changelog Lite.
 *
 * A changelog widget is a script embedded on somebody else's site, so the tests care about
 * the two things that can genuinely hurt a customer:
 *
 *   DRAFTS MUST NEVER LEAK. The public endpoint is filtered by a positive allow-list
 *   (`status = 'published'`), never by exclusion. Writing `status != 'archived'`, or
 *   forgetting the filter, publishes an unfinished announcement to a customer's homepage.
 *
 *   THE WIDGET MUST NOT INJECT. Entry bodies are delivered as structured blocks and
 *   rendered as text nodes, so nothing an author writes can execute on the host page.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface FeedData {
  feed: { id: number; name: string; slug: string; description: string; accent: string };
  entries: {
    id: number;
    title: string;
    body: string;
    status: string;
    kind: string;
    published_at: string | null;
    blocks: { type: string; text: string }[];
    reactions: { emoji: string; count: number }[];
  }[];
  subscriber_count: number;
  embed: { script: string; snippet: string };
}

async function purge(page: Page) {
  const data = await (await page.request.get("/api/feeds")).json();
  for (const f of (data.feeds ?? []) as { id: number }[]) {
    await page.request.delete(`/api/feeds?id=${f.id}`);
  }
}

test.beforeEach(async ({ page }) => {
  await purge(page);
});

async function createFeed(page: Page, name = uniq("Changelog")) {
  const r = await page.request.post("/api/feeds", {
    data: { name, description: "What shipped" },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).feed as { id: number; slug: string };
}

async function feed(page: Page, id: number): Promise<FeedData> {
  return await (await page.request.get(`/api/feeds?id=${id}`)).json();
}

async function createEntry(
  page: Page,
  feedId: number,
  opts: { title?: string; body?: string; status?: string; kind?: string } = {}
) {
  const r = await page.request.post("/api/entries", {
    data: {
      feed_id: feedId,
      title: opts.title ?? uniq("Release"),
      body: opts.body ?? "## Highlights\n- Something",
      status: opts.status ?? "published",
      kind: opts.kind ?? "minor",
    },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).entry as { id: number; title: string };
}

test.describe("Changelog Lite — drafts never leak", () => {
  test("a draft is absent from the public feed", async ({ page }) => {
    const created = await createFeed(page);
    const secret = uniq("Secret unreleased feature");

    await createEntry(page, created.id, { title: secret, status: "draft" });

    const publicData = await (
      await page.request.get(`/api/public/${created.slug}`)
    ).json();

    // The filter is a positive allow-list. An exclusion filter, or no filter at all,
    // would publish this to a customer's homepage.
    expect(publicData.entries.length).toBe(0);
    expect(JSON.stringify(publicData)).not.toContain(secret);
  });

  test("the admin view DOES show the draft", async ({ page }) => {
    const created = await createFeed(page);
    await createEntry(page, created.id, { title: "Draft here", status: "draft" });

    const admin = await feed(page, created.id);
    expect(admin.entries.length).toBe(1);
    expect(admin.entries[0].status).toBe("draft");
  });

  test("publishing makes it appear publicly", async ({ page }) => {
    const created = await createFeed(page);
    const entry = await createEntry(page, created.id, {
      title: "Soon public",
      status: "draft",
    });

    let publicData = await (
      await page.request.get(`/api/public/${created.slug}`)
    ).json();
    expect(publicData.entries.length).toBe(0);

    await page.request.patch("/api/entries", {
      data: { id: entry.id, status: "published" },
    });

    publicData = await (
      await page.request.get(`/api/public/${created.slug}`)
    ).json();
    expect(publicData.entries.length).toBe(1);
    expect(publicData.entries[0].title).toBe("Soon public");
  });

  test("unpublishing removes it from public again", async ({ page }) => {
    const created = await createFeed(page);
    const entry = await createEntry(page, created.id, {
      title: "Was public",
      status: "published",
    });

    await page.request.patch("/api/entries", {
      data: { id: entry.id, status: "draft" },
    });

    const publicData = await (
      await page.request.get(`/api/public/${created.slug}`)
    ).json();
    expect(publicData.entries.length).toBe(0);
  });

  test("a draft cannot receive a public reaction", async ({ page }) => {
    const created = await createFeed(page);
    const entry = await createEntry(page, created.id, { status: "draft" });

    const r = await page.request.post("/api/engage", {
      data: { entry_id: entry.id, emoji: "🚀" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/not published/i);
  });

  test("a draft gets no published_at date", async ({ page }) => {
    const created = await createFeed(page);
    const entry = await createEntry(page, created.id, { status: "draft" });

    const data = await feed(page, created.id);
    const found = data.entries.find((e) => e.id === entry.id)!;
    // a draft dated "now" would show a release date before it ever shipped
    expect(found.published_at).toBeNull();
  });

  test("publishing sets a date, unpublishing clears it", async ({ page }) => {
    const created = await createFeed(page);
    const entry = await createEntry(page, created.id, { status: "draft" });

    await page.request.patch("/api/entries", {
      data: { id: entry.id, status: "published" },
    });
    let data = await feed(page, created.id);
    expect(data.entries[0].published_at).not.toBeNull();

    await page.request.patch("/api/entries", {
      data: { id: entry.id, status: "draft" },
    });
    data = await feed(page, created.id);
    // re-publishing later must not silently reuse the old timestamp
    expect(data.entries[0].published_at).toBeNull();
  });
});

test.describe("Changelog Lite — the public endpoint", () => {
  test("answers CORS so a widget can fetch it", async ({ page }) => {
    const created = await createFeed(page);
    await createEntry(page, created.id, { status: "published" });

    const r = await page.request.fetch(`/api/public/${created.slug}`, {
      headers: { Origin: "https://customer.example" },
    });

    // a widget that cannot be fetched cross-origin does not work at all
    expect(r.headers()["access-control-allow-origin"]).toBe("*");
  });

  test("a preflight is answered", async ({ page }) => {
    const created = await createFeed(page);
    const r = await page.request.fetch(`/api/public/${created.slug}`, {
      method: "OPTIONS",
    });
    expect(r.status()).toBe(204);
    expect(r.headers()["access-control-allow-methods"]).toContain("GET");
  });

  test("a missing slug is a 404", async ({ page }) => {
    const r = await page.request.get("/api/public/nosuchfeed");
    expect(r.status()).toBe(404);
  });

  test("the feed meta is included", async ({ page }) => {
    const created = await createFeed(page, "Product updates");
    const data = await (
      await page.request.get(`/api/public/${created.slug}`)
    ).json();

    expect(data.feed.name).toBe("Product updates");
    expect(data.feed.slug).toBe(created.slug);
  });

  test("entries are ordered newest first", async ({ page }) => {
    const created = await createFeed(page);

    const first = await createEntry(page, created.id, {
      title: "Older",
      status: "published",
    });
    await page.request.patch("/api/entries", {
      data: { id: first.id, published_at: "2026-01-01T00:00:00Z" },
    });

    const second = await createEntry(page, created.id, {
      title: "Newer",
      status: "published",
    });
    await page.request.patch("/api/entries", {
      data: { id: second.id, published_at: "2026-06-01T00:00:00Z" },
    });

    const data = await (
      await page.request.get(`/api/public/${created.slug}`)
    ).json();
    expect(data.entries[0].title).toBe("Newer");
    expect(data.entries[1].title).toBe("Older");
  });
});

test.describe("Changelog Lite — body parsing", () => {
  test("markdown-ish headings, bullets and paragraphs become blocks", async ({
    page,
  }) => {
    const created = await createFeed(page);
    await createEntry(page, created.id, {
      title: "Body blocks",
      body: "A short intro.\n\n## Highlights\n- First\n- Second\n\nA closing note.",
      status: "published",
    });

    const data = await feed(page, created.id);
    const blocks = data.entries[0].blocks;

    expect(blocks.some((b) => b.type === "heading" && b.text === "Highlights")).toBe(
      true
    );
    expect(blocks.filter((b) => b.type === "bullet").length).toBe(2);
    expect(blocks.filter((b) => b.type === "paragraph").length).toBe(2);
  });

  test("a body of raw HTML is delivered as TEXT", async ({ page }) => {
    const created = await createFeed(page);
    await createEntry(page, created.id, {
      title: "Markup attempt",
      body: "<script>alert(1)</script> plain text",
      status: "published",
    });

    const data = await (
      await page.request.get(`/api/public/${created.slug}`)
    ).json();

    // The body arrives as structured blocks and the widget renders text nodes, so a
    // script tag in a changelog entry cannot execute on a customer's page.
    const serialised = JSON.stringify(data.entries[0].blocks);
    expect(serialised).toContain("script");
    // the raw tag survives as text, which is correct -- it just never becomes markup
    expect(data.entries[0].blocks[0].type).toBe("paragraph");
  });
});

test.describe("Changelog Lite — embed", () => {
  test("the embed script is real JavaScript with the origin baked in", async ({
    page,
  }) => {
    const created = await createFeed(page);
    const r = await page.request.get(`/api/embed/${created.slug}`);

    expect(r.status()).toBe(200);
    expect(r.headers()["content-type"]).toContain("javascript");

    const script = await r.text();
    expect(script).toContain(`"${created.slug}"`);
    // the origin is baked in so a host page cannot redirect the widget elsewhere
    expect(script).toContain("http://");
    expect(script).toContain("escapeHtml");
  });

  test("the embed escapes rather than interpolating raw values", async ({ page }) => {
    const created = await createFeed(page, 'Feed with "quotes" & <tags>');
    const script = await (await page.request.get(`/api/embed/${created.slug}`)).text();

    // the feed NAME is not interpolated into the script at all -- it is fetched at
    // runtime and escaped by the widget, which is why a hostile name cannot break out
    expect(script).not.toContain('<tags>');
  });

  test("the snippet names the container the script fills", async ({ page }) => {
    const created = await createFeed(page);
    const data = await feed(page, created.id);

    expect(data.embed.snippet).toContain(`openforge-changelog-${created.slug}`);
    expect(data.embed.snippet).toContain(`/api/embed/${created.slug}`);
  });

  test("a missing feed embed is a 404", async ({ page }) => {
    const r = await page.request.get("/api/embed/nosuchfeed");
    expect(r.status()).toBe(404);
  });
});

test.describe("Changelog Lite — reactions and subscribers", () => {
  test("a reaction increments", async ({ page }) => {
    const created = await createFeed(page);
    const entry = await createEntry(page, created.id, { status: "published" });

    await page.request.post("/api/engage", {
      data: { entry_id: entry.id, emoji: "🚀" },
    });
    const second = await page.request.post("/api/engage", {
      data: { entry_id: entry.id, emoji: "🚀" },
    });

    const data = await second.json();
    expect(data.reactions[0].emoji).toBe("🚀");
    expect(data.reactions[0].count).toBe(2);
  });

  test("reactions appear in the public feed", async ({ page }) => {
    const created = await createFeed(page);
    const entry = await createEntry(page, created.id, { status: "published" });

    await page.request.post("/api/engage", {
      data: { entry_id: entry.id, emoji: "🎉" },
    });

    const publicData = await (
      await page.request.get(`/api/public/${created.slug}`)
    ).json();
    expect(publicData.entries[0].reactions[0].emoji).toBe("🎉");
  });

  test("an absurdly long emoji is refused", async ({ page }) => {
    const created = await createFeed(page);
    const entry = await createEntry(page, created.id, { status: "published" });

    const r = await page.request.post("/api/engage", {
      data: { entry_id: entry.id, emoji: "not-an-emoji-at-all" },
    });
    expect(r.status()).toBe(400);
  });

  test("a malformed email is refused", async ({ page }) => {
    const created = await createFeed(page);
    const r = await page.request.put("/api/engage", {
      data: { feed_id: created.id, email: "nope" },
    });
    expect(r.status()).toBe(400);
  });

  test("subscribing twice does not double-count, and does not reveal it", async ({
    page,
  }) => {
    const created = await createFeed(page);

    const first = await page.request.put("/api/engage", {
      data: { feed_id: created.id, email: "ada@example.com" },
    });
    const second = await page.request.put("/api/engage", {
      data: { feed_id: created.id, email: "ada@example.com" },
    });

    expect(first.status()).toBe(201);
    expect(second.status()).toBe(201);

    // Both responses are identical: revealing "already subscribed" would turn this into a
    // way to test whether somebody is on a list.
    expect((await first.json()).count).toBe(1);
    expect((await second.json()).count).toBe(1);
  });
});

test.describe("Changelog Lite — management", () => {
  test("a duplicate changelog name is refused", async ({ page }) => {
    const name = uniq("Dupe");
    await createFeed(page, name);

    const r = await page.request.post("/api/feeds", { data: { name } });
    expect(r.status()).toBe(400);
  });

  test("a name is required", async ({ page }) => {
    const r = await page.request.post("/api/feeds", { data: { name: "  " } });
    expect(r.status()).toBe(400);
  });

  test("an entry needs a title", async ({ page }) => {
    const created = await createFeed(page);
    const r = await page.request.post("/api/entries", {
      data: { feed_id: created.id, title: "  " },
    });
    expect(r.status()).toBe(400);
  });

  test("deleting a changelog removes its entries", async ({ page }) => {
    const created = await createFeed(page);
    await createEntry(page, created.id, { status: "published" });

    const del = await page.request.delete(`/api/feeds?id=${created.id}`);
    expect(del.status()).toBe(200);

    const gone = await page.request.get(`/api/feeds?id=${created.id}`);
    expect(gone.status()).toBe(404);
  });

  test("listing without an id returns the list", async ({ page }) => {
    await createFeed(page);
    // Number(null) === 0 would take the detail branch
    const r = await page.request.get("/api/feeds");
    expect(r.status()).toBe(200);
    const data = await r.json();
    expect(Array.isArray(data.feeds)).toBe(true);
  });
});

test.describe("Changelog Lite — UI", () => {
  test("creates an entry through the UI and publishes it", async ({ page }) => {
    const created = await createFeed(page);

    await page.goto(`/?feed=${created.id}`);
    await page.getByTestId("compose-toggle").click();
    await page.getByTestId("entry-title").fill("Keyboard shortcuts");
    await page.getByTestId("entry-body").fill("## Added\n- Press / to search");
    await page.getByTestId("entry-publish").check();
    await page.getByTestId("save-entry").click();

    await expect(page.getByTestId("entry-list")).toContainText(
      "Keyboard shortcuts",
      { timeout: 20000 }
    );
  });

  test("a draft is visibly separated from published entries", async ({ page }) => {
    const created = await createFeed(page);
    await createEntry(page, created.id, {
      title: "Not yet announced",
      status: "draft",
    });

    await page.goto(`/?feed=${created.id}`);
    await expect(page.getByTestId("draft-list")).toContainText(
      "Not yet announced",
      { timeout: 20000 }
    );

    // "not public" is the SECTION HEADING, which sits outside the list, so asserting it on
    // the list could never pass. Assert the heading itself, and that the row offers a
    // publish control -- that is the visible separation the test is about.
    await expect(
      page.getByRole("heading", { name: /drafts.*not public/i })
    ).toBeVisible();

    const row = page.getByTestId("draft-list").locator("li").first();
    await expect(row.getByRole("button", { name: /publish/i })).toBeVisible();

    // and the published list must NOT contain it
    await expect(page.getByTestId("entry-list")).not.toContainText(
      "Not yet announced"
    );
  });

  test("unpublishing through the UI moves it to drafts", async ({ page }) => {
    const created = await createFeed(page);
    const entry = await createEntry(page, created.id, {
      title: "Toggle me",
      status: "published",
    });

    await page.goto(`/?feed=${created.id}`);
    await expect(page.getByTestId(`entry-${entry.id}`)).toBeVisible({
      timeout: 20000,
    });

    await page.getByTestId(`unpublish-${entry.id}`).click();

    await expect(page.getByTestId("draft-list")).toContainText("Toggle me", {
      timeout: 20000,
    });
  });

  test("captures screenshots", async ({ page }) => {
    const created = await page.request.post("/api/feeds", {
      data: {
        name: "Product updates",
        description: "New features, fixes and improvements, roughly every fortnight.",
      },
    });
    const feedId = (await created.json()).feed.id as number;

    const entries = [
      {
        title: "Integer money handling across the whole ledger",
        kind: "major",
        body: `Every amount is now stored and computed in integer cents. There is no float column left anywhere in the schema.

## Why this matters
- Taxes are rounded ONCE on the discounted base, not per line item
- Three people splitting $1.00 no longer produce a ledger that is one cent short
- Invoices can be audited by hand and the numbers will add up

## Upgrading
This is automatic. Existing totals are recalculated on first read.`,
        date: "2026-11-28T09:00:00Z",
      },
      {
        title: "Drag-and-drop card ordering that survives a reload",
        kind: "minor",
        body: `Board positions are now renumbered to contiguous integers after every move, inside one transaction.

## Fixed
- A card dropped between two others no longer vanishes
- Two cards can no longer share a position, so the order stops changing on reload
- Deleting a card closes the gap it left behind`,
        date: "2026-11-21T14:30:00Z",
      },
      {
        title: "Poll percentages now always total exactly 100%",
        kind: "fix",
        body: `Seven options with one vote each used to display percentages summing to 98% or 105%, depending on rounding.

Largest-remainder apportionment fixes it: the leftover point goes to the option with the largest fractional part. The column adds up because it is computed to add up, not because the numbers happened to work out.`,
        date: "2026-11-14T11:00:00Z",
      },
      {
        title: "Changelog widget: sub-10ms render",
        kind: "patch",
        body: "The embed now ships a single request and renders from structured blocks. No layout shift, no third-party font fetch.",
        date: "2026-11-07T16:00:00Z",
      },
    ];

    const ids: number[] = [];
    for (const entry of entries) {
      const r = await page.request.post("/api/entries", {
        data: {
          feed_id: feedId,
          title: entry.title,
          body: entry.body,
          kind: entry.kind,
          status: "published",
          published_at: entry.date,
        },
      });
      ids.push((await r.json()).entry.id as number);
    }

    // a draft, so the screenshot shows the drafts section working
    await page.request.post("/api/entries", {
      data: {
        feed_id: feedId,
        title: "Self-hosted webhooks (unreleased)",
        body: "## Planned\n- Retry with backoff\n- Signature verification",
        status: "draft",
        kind: "major",
      },
    });

    if (ids[0]) {
      await page.request.post("/api/engage", {
        data: { entry_id: ids[0], emoji: "🚀" },
      });
      await page.request.post("/api/engage", {
        data: { entry_id: ids[0], emoji: "🎉" },
      });
    }
    await page.request.put("/api/engage", {
      data: { feed_id: feedId, email: "ada@example.com" },
    });

    await page.goto(`/?feed=${feedId}`);
    await expect(page.getByTestId("entry-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: the composer open, which is the other half of the app
    await page.getByTestId("compose-toggle").click();
    await page.getByTestId("entry-title").fill("Webhook retries with backoff");
    await page.getByTestId("entry-body").fill(
      "## Added\n- Exponential backoff with jitter\n- Signature verification on every delivery\n\nA failed delivery is retried eight times before it is parked."
    );
    await page.getByTestId("entry-kind").selectOption("minor");
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
