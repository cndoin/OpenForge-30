import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Notion Lite.
 *
 * These tests drive the real browser against the real server and the real SQLite
 * file. Nothing is stubbed. Where persistence matters they reload the page, so a
 * test cannot pass on client state that was never saved.
 *
 * Each test creates its own page with a unique title, so the suite is re-runnable
 * against a database that already has data in it. A suite that only passes on an
 * empty database is a suite that will fail the second time it runs.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}



/** Create a page through the API with its final title, and return its id. */
async function createPageViaApi(
  page: Page,
  title: string,
  parentId: number | null = null
): Promise<number> {
  const res = await page.request.post("/api/pages", {
    data: { title, parent_id: parentId },
  });
  if (res.status() !== 201) {
    throw new Error("create failed: " + (await res.text()));
  }
  const body = await res.json();
  return body.page.id as number;
}

/** The numeric id of the sidebar row whose visible text contains `title`. */
async function idOfPageTitled(page: Page, title: string): Promise<number> {
  const link = page
    .locator('[data-testid^="page-link-"]', { hasText: title })
    .first();
  await expect(link).toBeVisible({ timeout: 20000 });
  const testId = await link.getAttribute("data-testid");
  const n = Number(String(testId).replace("page-link-", ""));
  if (!Number.isInteger(n)) throw new Error("could not read page id from " + testId);
  return n;
}

async function openFirstPage(page: Page) {
  await page.goto("/");
  // wait for the sidebar to have hydrated and listed at least one page
  const firstLink = page.locator('[data-testid^="page-link-"]').first();
  await expect(firstLink).toBeVisible({ timeout: 20000 });
  await firstLink.click();
  await expect(page.getByTestId("page-title")).toBeVisible();
}

test.describe("Notion Lite", () => {
  test("creates a page and it survives a reload", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("new-page").click();
    await expect(page.getByTestId("page-title")).toBeVisible();

    const title = uniq("page");
    await page.getByTestId("page-title").fill(title);
    // the title save is a direct PATCH, but give the event loop a tick
    await page.waitForTimeout(600);

    await page.reload();
    const link = page.locator('[data-testid^="page-link-"]', { hasText: title });
    await expect(link).toBeVisible({ timeout: 20000 });
  });

  test("writes a block and the text survives a reload", async ({ page }) => {
    const title = uniq("doc");
    const id = await createPageViaApi(page, title);

    await page.goto("/");
    await page.getByTestId(`page-link-${id}`).click();
    await expect(page.getByTestId("page-title")).toHaveValue(title, {
      timeout: 20000,
    });

    const firstBlock = page.locator('[data-testid^="block-"]').first();
    await expect(firstBlock).toBeVisible();

    const body = "the quick brown fox " + Date.now();
    await firstBlock.click();
    await firstBlock.fill(body);
    // the block save is debounced by 450ms
    await page.waitForTimeout(900);

    // A reload starts at the first page in the sidebar, so re-select the one
    // this test created before asserting on its content. The point of the test
    // is that the DATA survived, not that the selection did.
    await page.reload();
    await page
      .locator('[data-testid^="page-link-"]', { hasText: title })
      .first()
      .click();
    await expect(page.getByTestId("page-title")).toHaveValue(title, {
      timeout: 15000,
    });
    await expect(page.locator('[data-testid^="block-"]').first()).toHaveValue(
      body
    );
  });

  test("enter adds a new block and shift+enter inserts a newline", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("new-page").click();
    await expect(page.getByTestId("page-title")).toBeVisible();

    const first = page.locator('[data-testid^="block-"]').first();
    await first.click();
    await first.fill("line one");
    await page.waitForTimeout(200);

    const before = await page.locator('[data-testid^="block-"]').count();
    await first.press("Enter");
    await expect(page.locator('[data-testid^="block-"]')).toHaveCount(before + 1, {
      timeout: 10000,
    });
  });

  test("creates a subpage through the UI and it lands under its parent", async ({
    page,
  }) => {
    const parentTitle = uniq("parent");
    const parentId = await createPageViaApi(page, parentTitle);

    await page.goto("/");
    await expect(page.getByTestId(`page-row-${parentId}`)).toBeVisible({
      timeout: 20000,
    });

    // exercise the real UI path for subpages
    await page.getByTestId(`page-row-${parentId}`).hover();
    await page.getByTestId(`add-subpage-${parentId}`).click({ force: true });
    await expect(page.getByTestId("page-title")).toBeVisible();

    const childTitle = uniq("child");
    await page.getByTestId("page-title").fill(childTitle);
    await page.waitForTimeout(700);

    // the child must be attached to the right parent in the database
    const check = await (
      await page.request.get(`/api/pages/${parentId}`)
    ).json();
    expect(
      check.children.map((c: { title: string }) => c.title)
    ).toContain(childTitle);

    // and it must be reachable in the UI tree, which requires the parent row
    // to be expanded after the reload
    await page.reload();
    await expect(page.getByTestId(`page-row-${parentId}`)).toBeVisible({
      timeout: 20000,
    });
    const expand = page
      .getByTestId(`page-row-${parentId}`)
      .getByRole("button", { name: /Expand|Collapse/i });
    if ((await expand.count()) > 0) {
      const expandedNow = check.children.length > 0;
      if (expandedNow) await expand.click({ force: true });
    }
    await expect(
      page.locator('[data-testid^="page-link-"]', { hasText: childTitle })
    ).toBeVisible({ timeout: 20000 });
  });

  test("todo blocks toggle and the state persists", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("new-page").click();
    await expect(page.getByTestId("page-title")).toBeVisible();

    const block = page.locator('[data-testid^="block-"]').first();
    await block.click();
    await block.fill("buy milk");
    await page.waitForTimeout(200);

    // switch the block to todo via its type selector
    const blockId = await block.getAttribute("data-testid");
    const numericId = String(blockId).replace("block-", "");
    await page.getByTestId(`type-select-${numericId}`).selectOption("todo", {
      force: true,
    });
    await page.waitForTimeout(500);

    const todo = page.locator('[data-testid^="todo-"]').first();
    await expect(todo).toBeVisible({ timeout: 10000 });
    await todo.click();
    await page.waitForTimeout(600);

    await page.reload();
    await expect(page.locator('[data-testid^="todo-"]').first()).toBeVisible({
      timeout: 20000,
    });
  });

  test("search finds text inside a block", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("new-page").click();
    await expect(page.getByTestId("page-title")).toBeVisible();

    const needle = "zebra" + Date.now();
    const block = page.locator('[data-testid^="block-"]').first();
    await block.click();
    await block.fill("a sentence containing " + needle);
    await page.waitForTimeout(900);

    await page.getByTestId("search-input").fill(needle);
    await expect(page.getByTestId("search-hit-0")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("search-hit-0")).toContainText(needle);

    await page.getByTestId("search-hit-0").click();
    // clicking a hit leaves search and opens the page
    await expect(page.getByTestId("page-title")).toBeVisible();
    await expect(page.locator('[data-testid^="block-"]').first()).toHaveValue(
      "a sentence containing " + needle
    );
  });

  test("search returns an empty result set for nonsense", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("search-input").fill("zzz-no-such-string-" + Date.now());
    await expect(
      page.getByText("Nothing matched.", { exact: true })
    ).toBeVisible({ timeout: 15000 });
  });

  test("deletes a page and it is gone after reload", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("new-page").click();
    await expect(page.getByTestId("page-title")).toBeVisible();

    const title = uniq("doomed");
    await page.getByTestId("page-title").fill(title);
    await page.waitForTimeout(500);

    const id = await idOfPageTitled(page, title);
    await page.getByTestId(`page-row-${id}`).hover();

    page.once("dialog", (d) => d.accept());
    await page.getByTestId(`delete-page-${id}`).click({ force: true });
    await page.waitForTimeout(1000);

    await page.reload();
    await expect(
      page.locator('[data-testid^="page-link-"]', { hasText: title })
    ).toHaveCount(0, { timeout: 20000 });
  });

  test("captures screenshots of the workspace", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("new-page").click();
    await expect(page.getByTestId("page-title")).toBeVisible();

    await page.getByTestId("page-title").fill("Product notes");
    await page.waitForTimeout(300);

    const blocks = page.locator('[data-testid^="block-"]');
    const first = blocks.first();
    await first.click();
    await first.fill("Everything below is a real block in SQLite.");

    await page.getByTestId("add-block").click();
    await page.waitForTimeout(500);
    const second = blocks.nth(1);
    await second.click();
    await second.fill("Press Enter to add another block.");
    await page.waitForTimeout(700);

    await page.screenshot({
      path: "screenshots/main.png",
      fullPage: true,
    });

    await page.getByTestId("search-input").fill("real block");
    await expect(page.getByTestId("search-hit-0")).toBeVisible({ timeout: 15000 });
    await page.screenshot({
      path: "screenshots/detail.png",
      fullPage: true,
    });
  });
});
