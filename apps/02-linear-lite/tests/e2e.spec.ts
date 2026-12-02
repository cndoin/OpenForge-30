import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Linear Lite.
 *
 * Fixtures are created through the API with their final values, never typed
 * through the UI and then corrected. That is deliberate: an earlier version of
 * the app-01 suite created "Untitled" pages and renamed them afterwards, which
 * left orphans when a test failed in between and made the suite order-dependent.
 * A test fixture should be created in its final state.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

async function createIssue(
  page: Page,
  opts: {
    title: string;
    state?: string;
    priority?: string;
    description?: string;
    assignee?: string;
  }
): Promise<{ id: number; identifier: string }> {
  const res = await page.request.post("/api/issues", { data: opts });
  expect(res.status()).toBe(201);
  const body = await res.json();
  return { id: body.issue.id, identifier: body.issue.identifier };
}

test.describe("Linear Lite", () => {
  test("creates an issue and it is in the backlog after reload", async ({
    page,
  }) => {
    const title = uniq("issue");
    await createIssue(page, { title });

    await page.goto("/");
    await expect(page.locator(`text=${title}`).first()).toBeVisible({
      timeout: 20000,
    });

    await page.reload();
    await expect(page.locator(`text=${title}`).first()).toBeVisible({
      timeout: 20000,
    });
  });

  test("creates an issue through the UI", async ({ page }) => {
    await page.goto("/");
    const title = uniq("ui-issue");

    await page.getByTestId("add-issue-backlog").click();
    const input = page.getByTestId("new-issue-input-backlog");
    await expect(input).toBeVisible();
    await input.fill(title);
    await input.press("Enter");

    await expect(page.locator(`text=${title}`).first()).toBeVisible({
      timeout: 20000,
    });
    // and it must actually be persisted, not just in local state
    const listed = await (await page.request.get("/api/issues")).json();
    expect(listed.issues.some((i: { title: string }) => i.title === title)).toBe(
      true
    );
  });

  test("moves an issue between columns and the move persists", async ({
    page,
  }) => {
    const title = uniq("movable");
    const { id } = await createIssue(page, { title, state: "todo" });

    await page.goto("/");
    const card = page.getByTestId(`issue-card-${id}`);
    await expect(card).toBeVisible({ timeout: 20000 });

    // the drag path
    await card.dragTo(page.getByTestId("column-in_progress"));

    await expect(
      page.getByTestId("column-in_progress").getByTestId(`issue-card-${id}`)
    ).toBeVisible({ timeout: 20000 });

    await page.reload();
    await expect(
      page.getByTestId("column-in_progress").getByTestId(`issue-card-${id}`)
    ).toBeVisible({ timeout: 20000 });
  });

  test("a moved issue keeps its new state in the database", async ({ page }) => {
    const { id } = await createIssue(page, { title: uniq("dbcheck") });
    await page.goto("/");
    await page.getByTestId(`issue-card-${id}`).click();
    await page.getByTestId("detail-state").selectOption("done");
    await page.waitForTimeout(600);

    const one = await (await page.request.get(`/api/issues/${id}`)).json();
    expect(one.issue.state).toBe("done");
  });

  test("edits the title, priority and assignee and they persist", async ({
    page,
  }) => {
    const { id } = await createIssue(page, { title: uniq("editable") });

    await page.goto("/");
    await page.getByTestId(`issue-card-${id}`).click();

    const newTitle = uniq("renamed");
    await page.getByTestId("detail-title").fill(newTitle);
    await page.getByTestId("detail-priority").selectOption("urgent");
    await page.getByTestId("detail-assignee").fill("ada");
    await page.waitForTimeout(800);

    await page.reload();
    const one = await (await page.request.get(`/api/issues/${id}`)).json();
    expect(one.issue.title).toBe(newTitle);
    expect(one.issue.priority).toBe("urgent");
    expect(one.issue.assignee).toBe("ada");
  });

  test("description and comments persist across reloads", async ({ page }) => {
    const { id } = await createIssue(page, { title: uniq("discussion") });

    await page.goto("/");
    await page.getByTestId(`issue-card-${id}`).click();

    const desc = "Steps to reproduce: " + Date.now();
    await page.getByTestId("detail-description").fill(desc);
    await page.waitForTimeout(700);

    const comment = "this is a real comment " + Date.now();
    await page.getByTestId("comment-input").fill(comment);
    await page.getByTestId("comment-submit").click();
    await expect(page.locator(`text=${comment}`)).toBeVisible({
      timeout: 20000,
    });

    await page.reload();
    await page.getByTestId(`issue-card-${id}`).click();
    await expect(page.getByTestId("detail-description")).toHaveValue(desc, {
      timeout: 20000,
    });
    await expect(page.locator(`text=${comment}`)).toBeVisible({
      timeout: 20000,
    });
  });

  test("search narrows the board, and a reload clears the filter", async ({
    page,
  }) => {
    const needle = uniq("needle");
    await createIssue(page, { title: `an issue about ${needle}` });
    await createIssue(page, { title: uniq("unrelated") });

    await page.goto("/");
    // the board fetches after mount, so wait for it to have data before
    // reading the count -- otherwise this races and reads 0
    await expect
      .poll(
        async () =>
          Number(
            /(\d+)/.exec(await page.getByTestId("issue-count").innerText())![1]
          ),
        { timeout: 20000 }
      )
      .toBeGreaterThan(1);
    const before = Number(
      /(\d+)/.exec(await page.getByTestId("issue-count").innerText())![1]
    );

    await page.getByTestId("search").fill(needle);
    await expect(page.getByTestId("issue-count")).toHaveText("1 issue", {
      timeout: 20000,
    });
    await expect(page.locator(`text=${needle}`).first()).toBeVisible({
      timeout: 20000,
    });

    // A reload drops the filter on purpose -- a search box that is still
    // filtered tomorrow reads as data loss. What matters is that the records
    // were never deleted, so the full count comes back.
    await page.reload();
    await expect(page.getByTestId("issue-count")).toHaveText(`${before} issues`, {
      timeout: 20000,
    });
    await expect(page.getByTestId("search")).toHaveValue("");
  });

  test("priority filter narrows the board", async ({ page }) => {
    await createIssue(page, { title: uniq("high"), priority: "high" });
    await createIssue(page, { title: uniq("low"), priority: "low" });

    await page.goto("/");
    await page.getByTestId("priority-filter").selectOption("high");
    await page.waitForTimeout(700);

    const count = await page.getByTestId("issue-count").innerText();
    expect(count).toMatch(/\d+ issue/);
    const n = Number(/(\d+)/.exec(count)![1]);
    expect(n).toBeGreaterThan(0);

    // every visible card must be high priority
    const cards = page.locator('[data-testid^="issue-card-"]');
    const total = await cards.count();
    for (let i = 0; i < total; i++) {
      const r = await page.request.get(
        `/api/issues/${(await cards.nth(i).getAttribute("data-testid"))!.replace(
          "issue-card-",
          ""
        )}`
      );
      const body = await r.json();
      expect(body.issue.priority).toBe("high");
    }
  });

  test("deletes an issue and it stays gone", async ({ page }) => {
    const title = uniq("doomed");
    const { id } = await createIssue(page, { title });

    await page.goto("/");
    await page.getByTestId(`issue-card-${id}`).click();

    page.once("dialog", (d) => d.accept());
    await page.getByTestId("delete-issue").click();
    await page.waitForTimeout(800);

    const check = await page.request.get(`/api/issues/${id}`);
    expect(check.status()).toBe(404);

    await page.reload();
    await expect(page.locator(`text=${title}`)).toHaveCount(0, {
      timeout: 20000,
    });
  });

  test("captures screenshots", async ({ page }) => {
    const stamp = Date.now();
    await createIssue(page, {
      title: "Fix the login redirect loop",
      state: "in_progress",
      priority: "urgent",
      assignee: "ada",
      description: "After signing in the browser bounces between /login and /app.",
    });
    await createIssue(page, {
      title: "Add CSV export to the reports page",
      state: "todo",
      priority: "medium",
    });
    await createIssue(page, {
      title: "Upgrade to Node 24",
      state: "backlog",
      priority: "low",
    });
    await createIssue(page, {
      title: `Ship the ${stamp} release notes`,
      state: "done",
      priority: "high",
    });

    await page.goto("/");
    await expect(page.getByTestId("issue-count")).toBeVisible({
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // open the first card so the detail drawer is visible in the second shot
    const first = page.locator('[data-testid^="issue-card-"]').first();
    await first.click();
    await expect(page.getByTestId("detail-title")).toBeVisible({
      timeout: 20000,
    });
    const c = "I can reproduce this on Safari 18 as well.";
    await page.getByTestId("comment-input").fill(c);
    await page.getByTestId("comment-submit").click();
    await expect(page.locator(`text=${c}`)).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
