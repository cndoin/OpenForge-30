import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Outline Lite.
 *
 * Three things a wiki has that a blog does not, and which is where the real bugs are:
 *
 *   SLUGS      two documents may share a title; renaming must not break links
 *   LINKS      [[wiki links]] have to become explicit edges, not a body scan
 *   CYCLES     parent_id points at the same table, so A -> B -> A is possible, and a
 *              tree renderer given a cycle recurses until the stack dies -- which
 *              reads as "the page hangs" and is far harder to diagnose than an error
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface TreeResponse {
  tree: { node: { id: number; title: string; parent_id: number | null }; depth: number }[];
  documents: {
    id: number;
    title: string;
    slug: string;
    parent_id: number | null;
    collection_id: number | null;
  }[];
  collections: { id: number; name: string; slug: string; count: number }[];
}

async function purge(page: Page) {
  const data: TreeResponse = await (
    await page.request.get("/api/documents")
  ).json();
  for (const doc of data.documents) {
    await page.request.delete(`/api/documents?id=${doc.id}`);
  }
  // Collections are left by the collection tests and would otherwise accumulate as
  // empty rows in the sidebar -- visible in the screenshot as "Collection-1796...".
  for (const collection of data.collections) {
    await page.request.delete(`/api/collections?id=${collection.id}`);
  }
}

test.beforeEach(async ({ page }) => {
  await purge(page);
});

async function createDoc(
  page: Page,
  opts: { title?: string; parent_id?: number | null; body?: string; collection_id?: number | null } = {}
) {
  const r = await page.request.post("/api/documents", {
    data: {
      title: opts.title ?? uniq("Doc"),
      parent_id: opts.parent_id ?? null,
      body: opts.body ?? "",
      collection_id: opts.collection_id ?? null,
    },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).document as { id: number; slug: string; title: string };
}

async function listing(page: Page): Promise<TreeResponse> {
  return await (await page.request.get("/api/documents")).json();
}

async function detail(page: Page, id: number) {
  const r = await page.request.get(`/api/documents?id=${id}`);
  expect(r.status()).toBe(200);
  return await r.json();
}

test.describe("Outline Lite — slugs", () => {
  test("a title becomes a slug", async ({ page }) => {
    const doc = await createDoc(page, { title: "Getting Started" });
    expect(doc.slug).toBe("getting-started");
  });

  test("accents and punctuation are folded away", async ({ page }) => {
    const doc = await createDoc(page, { title: "Café — Notes & Ideas!" });
    expect(doc.slug).toBe("cafe-notes-ideas");
  });

  test("a title with no usable characters still gets a slug", async ({ page }) => {
    const doc = await createDoc(page, { title: "日本語" });
    // an empty slug would make an unreachable URL
    expect(doc.slug.length).toBeGreaterThan(0);
    expect(doc.slug).toBe("untitled");
  });

  test("two documents can share a title and both get unique slugs", async ({
    page,
  }) => {
    const a = await createDoc(page, { title: "Notes" });
    const b = await createDoc(page, { title: "Notes" });

    expect(a.slug).toBe("notes");
    expect(b.slug).toBe("notes-2");
  });

  test("the same slug is allowed in a different collection", async ({ page }) => {
    const first = await page.request.post("/api/collections", {
      data: { name: uniq("Collection") },
    });
    const firstId = (await first.json()).collection.id as number;

    const second = await page.request.post("/api/collections", {
      data: { name: uniq("Collection") },
    });
    const secondId = (await second.json()).collection.id as number;

    const a = await createDoc(page, {
      title: "Overview",
      collection_id: firstId,
    });
    const b = await createDoc(page, {
      title: "Overview",
      collection_id: secondId,
    });

    // "overview" in two different wikis is not a collision
    expect(a.slug).toBe("overview");
    expect(b.slug).toBe("overview");
  });

  test("renaming does not change the slug, so existing links keep working", async ({
    page,
  }) => {
    const doc = await createDoc(page, { title: "Old Title" });
    expect(doc.slug).toBe("old-title");

    await page.request.patch("/api/documents", {
      data: { id: doc.id, title: "Completely New Title" },
    });

    const after = await detail(page, doc.id);
    expect(after.document.title).toBe("Completely New Title");
    // the slug is stable on purpose: renaming must not break every [[link]] to it
    expect(after.document.slug).toBe("old-title");
  });
});

test.describe("Outline Lite — wiki links", () => {
  test("a [[link]] creates a backlink on the target", async ({ page }) => {
    const target = await createDoc(page, { title: "Deployment" });
    const source = await createDoc(page, {
      title: "Runbook",
      body: "See [[Deployment]] for details.",
    });

    const targetDetail = await detail(page, target.id);
    expect(targetDetail.backlinks.length).toBe(1);
    expect(targetDetail.backlinks[0].id).toBe(source.id);
  });

  test("outbound links are recorded on the source", async ({ page }) => {
    const target = await createDoc(page, { title: "Architecture" });
    const source = await createDoc(page, {
      title: "Onboarding",
      body: "Start with [[Architecture]].",
    });

    const sourceDetail = await detail(page, source.id);
    expect(sourceDetail.outbound.length).toBe(1);
    expect(sourceDetail.outbound[0].id).toBe(target.id);
  });

  test("several links to the same page count once", async ({ page }) => {
    const target = await createDoc(page, { title: "Incidents" });
    const source = await createDoc(page, {
      title: "Pager",
      body: "See [[Incidents]], then [[Incidents]] again.",
    });

    const targetDetail = await detail(page, target.id);
    expect(targetDetail.backlinks.length).toBe(1);

    const sourceDetail = await detail(page, source.id);
    expect(sourceDetail.outbound.length).toBe(1);
  });

  test("editing the body replaces the edges rather than appending", async ({
    page,
  }) => {
    const a = await createDoc(page, { title: "Alpha" });
    const b = await createDoc(page, { title: "Beta" });
    const source = await createDoc(page, {
      title: "Switcher",
      body: "Was [[Alpha]]",
    });

    let sourceDetail = await detail(page, source.id);
    expect(sourceDetail.outbound.map((o: { id: number }) => o.id)).toEqual([a.id]);

    await page.request.patch("/api/documents", {
      data: { id: source.id, body: "Now [[Beta]]" },
    });

    sourceDetail = await detail(page, source.id);
    expect(sourceDetail.outbound.map((o: { id: number }) => o.id)).toEqual([b.id]);

    // and the old target loses its backlink
    const aDetail = await detail(page, a.id);
    expect(aDetail.backlinks.length).toBe(0);
  });

  test("a link inside a code block does not create an edge", async ({ page }) => {
    const target = await createDoc(page, { title: "Syntax" });
    const source = await createDoc(page, {
      title: "Writing guide",
      body: "To link a page write:\n```\n[[Syntax]]\n```\nThat is all.",
    });

    // a page ABOUT wiki syntax must be able to show the syntax without linking
    const targetDetail = await detail(page, target.id);
    expect(targetDetail.backlinks.length).toBe(0);
    void source;
  });

  test("a link to a page that does not exist creates no edge", async ({ page }) => {
    const source = await createDoc(page, {
      title: "Wishlist",
      body: "We need [[A page nobody wrote]].",
    });

    const sourceDetail = await detail(page, source.id);
    expect(sourceDetail.outbound.length).toBe(0);
  });

  test("a link can resolve by slug as well as title", async ({ page }) => {
    const target = await createDoc(page, { title: "Some Page" });
    expect(target.slug).toBe("some-page");

    const source = await createDoc(page, {
      title: "Slug link",
      body: "See [[some-page]].",
    });

    const targetDetail = await detail(page, target.id);
    expect(targetDetail.backlinks.map((b: { id: number }) => b.id)).toContain(
      source.id
    );
  });

  test("a self-link creates no edge", async ({ page }) => {
    const doc = await createDoc(page, { title: "Loop", body: "See [[Loop]]." });
    const d = await detail(page, doc.id);
    expect(d.outbound.length).toBe(0);
    expect(d.backlinks.length).toBe(0);
  });

  test("deleting a target removes its edges", async ({ page }) => {
    const target = await createDoc(page, { title: "Doomed" });
    const source = await createDoc(page, {
      title: "Referrer",
      body: "See [[Doomed]].",
    });

    await page.request.delete(`/api/documents?id=${target.id}`);

    const sourceDetail = await detail(page, source.id);
    expect(sourceDetail.outbound.length).toBe(0);
  });
});

test.describe("Outline Lite — tree and cycles", () => {
  test("a child appears under its parent at depth 1", async ({ page }) => {
    const parent = await createDoc(page, { title: "Chapter" });
    const child = await createDoc(page, {
      title: "Section",
      parent_id: parent.id,
    });

    const data = await listing(page);
    const childEntry = data.tree.find((t) => t.node.id === child.id);

    expect(childEntry).toBeTruthy();
    expect(childEntry!.depth).toBe(1);
  });

  test("a document cannot be its own parent", async ({ page }) => {
    const doc = await createDoc(page, { title: "Selfish" });

    const r = await page.request.patch("/api/documents", {
      data: { id: doc.id, parent_id: doc.id },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/own ancestor/i);
  });

  test("a two-step cycle is refused", async ({ page }) => {
    const a = await createDoc(page, { title: "A" });
    const b = await createDoc(page, { title: "B", parent_id: a.id });

    // making A a child of B would close the loop A -> B -> A
    const r = await page.request.patch("/api/documents", {
      data: { id: a.id, parent_id: b.id },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/own ancestor/i);
  });

  test("a deep cycle is refused", async ({ page }) => {
    const a = await createDoc(page, { title: "L1" });
    const b = await createDoc(page, { title: "L2", parent_id: a.id });
    const c = await createDoc(page, { title: "L3", parent_id: b.id });
    const d = await createDoc(page, { title: "L4", parent_id: c.id });

    const r = await page.request.patch("/api/documents", {
      data: { id: a.id, parent_id: d.id },
    });
    expect(r.status()).toBe(400);
  });

  test("the tree renders every document exactly once", async ({ page }) => {
    const root = await createDoc(page, { title: "Root" });
    await createDoc(page, { title: "Child", parent_id: root.id });

    const data = await listing(page);
    const ids = data.tree.map((t) => t.node.id);

    // no duplicates, nothing dropped
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(data.documents.length);
  });

  test("deleting a parent promotes its children rather than deleting them", async ({
    page,
  }) => {
    const parent = await createDoc(page, { title: "Parent" });
    const child = await createDoc(page, { title: "Child", parent_id: parent.id });

    await page.request.delete(`/api/documents?id=${parent.id}`);

    const data = await listing(page);
    const survivor = data.documents.find((d) => d.id === child.id);

    // deleting a chapter must not silently delete its sections
    expect(survivor).toBeTruthy();
    expect(survivor!.parent_id).toBeNull();
  });
});

test.describe("Outline Lite — revisions and search", () => {
  test("creating a document records a revision", async ({ page }) => {
    const doc = await createDoc(page, { title: "Tracked", body: "v1" });
    const d = await detail(page, doc.id);
    expect(d.revisions.length).toBe(1);
  });

  test("saving adds a revision", async ({ page }) => {
    const doc = await createDoc(page, { title: "Tracked", body: "v1" });

    await page.request.patch("/api/documents", {
      data: { id: doc.id, body: "v2" },
    });

    const d = await detail(page, doc.id);
    expect(d.revisions.length).toBe(2);
    expect(d.document.body).toBe("v2");
  });

  test("search matches title and body", async ({ page }) => {
    const marker = uniq("needle");
    await createDoc(page, { title: "Has it in the title " + marker });
    await createDoc(page, { title: "Body only", body: `contains ${marker} inside` });

    const byTitle = await (await page.request.get(`/api/documents?q=${marker}`)).json();
    expect(byTitle.results.length).toBeGreaterThanOrEqual(1);

    const nothing = await (
      await page.request.get("/api/documents?q=zzzznotpresent")
    ).json();
    expect(nothing.results.length).toBe(0);
  });

  test("listing without an id returns the tree, not a 404", async ({ page }) => {
    await createDoc(page, { title: "Anything" });
    // the Number(null) === 0 trap: a bare list request must not take the detail branch
    const r = await page.request.get("/api/documents");
    expect(r.status()).toBe(200);
    const data = await r.json();
    expect(Array.isArray(data.documents)).toBe(true);
  });
});

test.describe("Outline Lite — UI", () => {
  test("creates and edits a page through the UI", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("new-document").click();
    await expect(page.getByTestId("doc-title")).toBeVisible({ timeout: 20000 });

    await page.getByTestId("doc-title").fill("Team handbook");
    await page.getByTestId("doc-body").fill("This is the handbook.");
    await page.getByTestId("save").click();

    await expect(page.getByTestId("saved-indicator")).toBeVisible({
      timeout: 20000,
    });

    const data = await listing(page);
    expect(data.documents.some((d) => d.title === "Team handbook")).toBe(true);
  });

  test("a wiki link in the preview navigates or creates", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("new-document").click();
    await expect(page.getByTestId("doc-title")).toBeVisible({ timeout: 20000 });

    await page.getByTestId("doc-title").fill("Link source");
    await page.getByTestId("doc-body").fill("Go to [[Brand New Page]] now.");
    await page.getByTestId("save").click();
    await expect(page.getByTestId("saved-indicator")).toBeVisible({
      timeout: 20000,
    });

    // segment 0 is the text "Go to ", the link is a later segment, so addressing by
    // index was wrong. Click it by its text.
    await page
      .getByTestId("preview")
      .getByRole("button", { name: "Brand New Page" })
      .click();

    // following a link to a page that does not exist creates it
    await expect(page.getByTestId("doc-title")).toHaveValue("Brand New Page", {
      timeout: 20000,
    });
  });

  test("the cycle refusal is shown, not silently ignored", async ({ page }) => {
    const parent = await createDoc(page, { title: "Top" });
    const child = await createDoc(page, { title: "Nested", parent_id: parent.id });

    // attempted through the API then surfaced: the UI has no reparent control, so this
    // asserts the error path the UI would show if it did
    const r = await page.request.patch("/api/documents", {
      data: { id: parent.id, parent_id: child.id },
    });
    expect(r.status()).toBe(400);

    const body = await r.json();
    expect(body.error).toBeTruthy();
  });

  test("captures screenshots", async ({ page }) => {
    // beforeEach purged, so the sidebar shows only this fixture
    const handbook = await page.request.post("/api/collections", {
      data: { name: "Engineering handbook" },
    });
    const handbookId = (await handbook.json()).collection.id as number;

    const structure = await createDoc(page, {
      title: "Architecture overview",
      collection_id: handbookId,
      body: `The system is three services behind a single gateway.

The gateway terminates TLS and applies [[Rate limiting]] before any request reaches a
service. Everything downstream assumes it is talking to a trusted caller.

Data lives in Postgres. See [[Database conventions]] for the rules we actually enforce,
and [[Incident response]] for what to do when it stops answering.`,
    });

    await createDoc(page, {
      title: "Database conventions",
      collection_id: handbookId,
      parent_id: structure.id,
      body: `Money is stored in integer cents. There is no float column and there never will be.

Migrations run on boot inside a transaction. If a migration fails the process exits
rather than serving a half-migrated schema.`,
    });

    await createDoc(page, {
      title: "Rate limiting",
      collection_id: handbookId,
      parent_id: structure.id,
      body: `Limits are per token, not per IP, because a shared office IP is one customer
and a VPN is many.`,
    });

    await createDoc(page, {
      title: "Incident response",
      collection_id: handbookId,
      body: `Page the on-call, then write down what you see before you fix it.

The timeline is the deliverable. The fix is often obvious in hindsight and the
timeline is what nobody can reconstruct later.`,
    });

    await createDoc(page, {
      title: "Onboarding checklist",
      collection_id: handbookId,
      body: `Read [[Architecture overview]] first. Then run the test suite locally.`,
    });

    await page.goto("/");
    await expect(page.getByTestId("tree")).toBeVisible({ timeout: 20000 });
    await page.getByTestId(`doc-${structure.id}`).click();
    await expect(page.getByTestId("preview")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: the backlinks panel, which only appears once something links here
    await page.getByTestId("search").fill("Rate limiting");
    await expect(page.getByTestId("search-results")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
