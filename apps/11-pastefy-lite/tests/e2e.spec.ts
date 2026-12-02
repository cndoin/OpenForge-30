import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Pastefy Lite.
 *
 * The rules that matter here are all about what a stranger can reach:
 *
 *   - a private paste without its password returns 401 and no content
 *   - an unlisted paste is reachable by slug but not listed
 *   - an expired paste returns 410 and is then actually gone
 *   - a burn-after-read paste is served exactly ONCE
 *
 * The last one is the one worth testing twice concurrently, because "read once"
 * implemented as read-then-delete serves the content twice. A sequential test
 * would pass against that bug.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface Created {
  slug: string;
}

async function createPaste(
  page: Page,
  data: Record<string, unknown>
): Promise<Created> {
  const r = await page.request.post("/api/pastes", { data });
  expect(r.status()).toBe(201);
  return (await r.json()).paste as Created;
}

test.describe("Pastefy Lite — access rules", () => {
  test("a public paste is readable and counted", async ({ page }) => {
    const { slug } = await createPaste(page, {
      title: "Notes",
      content: "hello world",
    });

    const r = await page.request.get(`/api/pastes/${slug}`);
    expect(r.status()).toBe(200);
    const body = await r.json();
    expect(body.paste.content).toBe("hello world");
    expect(body.paste.views).toBe(1);

    const second = await page.request.get(`/api/pastes/${slug}`);
    expect((await second.json()).paste.views).toBe(2);
  });

  test("a private paste refuses without a password and leaks no content", async ({
    page,
  }) => {
    const secret = "the-secret-" + uniq("x");
    const { slug } = await createPaste(page, {
      title: "Private",
      content: secret,
      visibility: "private",
      password: "hunter2",
    });

    const noPw = await page.request.get(`/api/pastes/${slug}`);
    expect(noPw.status()).toBe(401);
    const body = await noPw.json();
    // the body must not contain the content at all -- not even truncated
    expect(JSON.stringify(body)).not.toContain(secret);
    expect(body.needs_password).toBe(true);

    const wrong = await page.request.get(`/api/pastes/${slug}`, {
      headers: { "x-paste-password": "wrong" },
    });
    expect(wrong.status()).toBe(401);

    const right = await page.request.get(`/api/pastes/${slug}`, {
      headers: { "x-paste-password": "hunter2" },
    });
    expect(right.status()).toBe(200);
    expect((await right.json()).paste.content).toBe(secret);
  });

  test("a private paste needs a password at creation", async ({ page }) => {
    const r = await page.request.post("/api/pastes", {
      data: {
        title: "x",
        content: "y",
        visibility: "private",
      },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/needs a password/i);
  });

  test("an unlisted paste is reachable by slug but absent from the list", async ({
    page,
  }) => {
    const title = uniq("unlisted");
    const { slug } = await createPaste(page, {
      title,
      content: "hidden but linkable",
      visibility: "unlisted",
    });

    const direct = await page.request.get(`/api/pastes/${slug}`);
    expect(direct.status()).toBe(200);

    const list = await (await page.request.get("/api/pastes")).json();
    expect(
      list.pastes.some((p: { slug: string }) => p.slug === slug)
    ).toBe(false);
  });

  test("deleting a protected paste needs the password", async ({ page }) => {
    const { slug } = await createPaste(page, {
      title: "protected",
      content: "x",
      visibility: "private",
      password: "hunter2",
    });

    const noPw = await page.request.delete(`/api/pastes/${slug}`);
    expect(noPw.status()).toBe(401);

    const del = await page.request.delete(`/api/pastes/${slug}`, {
      headers: { "x-paste-password": "hunter2" },
    });
    expect(del.status()).toBe(200);

    const after = await page.request.get(`/api/pastes/${slug}`, {
      headers: { "x-paste-password": "hunter2" },
    });
    expect(after.status()).toBe(404);
  });
});

test.describe("Pastefy Lite — expiry", () => {
  test("an expired paste returns 410 and is removed", async ({ page }) => {
    // create with a tiny expiry, then wait it out
    const { slug } = await createPaste(page, {
      title: "ephemeral",
      content: "gone soon",
      expires_in_hours: 0.0001, // ~0.36 seconds
    });

    await page.waitForTimeout(1200);

    const r = await page.request.get(`/api/pastes/${slug}`);
    expect(r.status()).toBe(410);
    expect((await r.json()).error).toMatch(/expired/i);

    // and it is really deleted, not just flagged
    const again = await page.request.get(`/api/pastes/${slug}`);
    expect(again.status()).toBe(404);
  });

  test("an expired paste is not in the public list", async ({ page }) => {
    const title = uniq("expiring");
    await createPaste(page, {
      title,
      content: "x",
      expires_in_hours: 0.0001,
    });
    await page.waitForTimeout(1200);

    const list = await (await page.request.get("/api/pastes")).json();
    expect(list.pastes.some((p: { title: string }) => p.title === title)).toBe(
      false
    );
  });

  test("a negative expiry is refused", async ({ page }) => {
    const r = await page.request.post("/api/pastes", {
      data: { content: "x", expires_in_hours: -5 },
    });
    expect(r.status()).toBe(400);
  });
});

test.describe("Pastefy Lite — burn after read", () => {
  test("the first read succeeds and the second does not", async ({ page }) => {
    const { slug } = await createPaste(page, {
      title: "one shot",
      content: "you only see this once",
      burn_after: true,
    });

    const first = await page.request.get(`/api/pastes/${slug}`);
    expect(first.status()).toBe(200);
    expect((await first.json()).paste.content).toBe("you only see this once");

    const second = await page.request.get(`/api/pastes/${slug}`);
    expect(second.status()).toBe(404);
  });

  test("two simultaneous reads cannot both succeed", async ({ page }) => {
    const { slug } = await createPaste(page, {
      title: "race",
      content: "contested",
      burn_after: true,
    });

    // Fire both at once. A read-then-delete implementation would let both see the
    // content; a conditional delete means exactly one wins.
    const [a, b] = await Promise.all([
      page.request.get(`/api/pastes/${slug}`),
      page.request.get(`/api/pastes/${slug}`),
    ]);

    const ok = [a, b].filter((r) => r.status() === 200);
    expect(ok.length).toBe(1);

    const winner = ok[0] === a ? a : b;
    expect((await winner.json()).paste.content).toBe("contested");
  });

  test("a burn paste with a password still burns only once", async ({ page }) => {
    const { slug } = await createPaste(page, {
      title: "protected burn",
      content: "burned",
      visibility: "private",
      password: "hunter2",
      burn_after: true,
    });

    // a wrong password must not consume it
    const wrong = await page.request.get(`/api/pastes/${slug}`, {
      headers: { "x-paste-password": "nope" },
    });
    expect(wrong.status()).toBe(401);

    const right = await page.request.get(`/api/pastes/${slug}`, {
      headers: { "x-paste-password": "hunter2" },
    });
    expect(right.status()).toBe(200);

    const after = await page.request.get(`/api/pastes/${slug}`, {
      headers: { "x-paste-password": "hunter2" },
    });
    expect(after.status()).toBe(404);
  });
});

test.describe("Pastefy Lite — validation", () => {
  test("an empty paste is refused", async ({ page }) => {
    const r = await page.request.post("/api/pastes", { data: { content: "" } });
    expect(r.status()).toBe(400);
  });

  test("an unknown syntax falls back to text rather than failing", async ({
    page,
  }) => {
    const { slug } = await createPaste(page, {
      content: "x",
      syntax: "cobol",
    });
    const r = await page.request.get(`/api/pastes/${slug}`);
    expect((await r.json()).paste.syntax).toBe("text");
  });

  test("a missing paste is a 404", async ({ page }) => {
    const r = await page.request.get("/api/pastes/doesnotexist");
    expect(r.status()).toBe(404);
  });
});

test.describe("Pastefy Lite — UI and links", () => {
  test("creates a paste through the UI and opens it", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("new-paste").click();

    await page.getByTestId("paste-title").fill("My snippet");
    await page.getByTestId("paste-content").fill("const x = 1;\nconsole.log(x);");
    await page.getByTestId("paste-syntax").selectOption("javascript");
    await page.getByTestId("create-paste").click();

    await expect(page.getByTestId("paste-body")).toContainText("const x = 1;", {
      timeout: 20000,
    });

    const list = await (await page.request.get("/api/pastes")).json();
    expect(list.pastes.some((p: { title: string }) => p.title === "My snippet")).toBe(
      true
    );
  });

  test("a direct link /p/<slug> opens the paste itself", async ({ page }) => {
    const { slug } = await createPaste(page, {
      title: "Shared link",
      content: "opened by url",
    });

    await page.goto(`/p/${slug}`);
    await expect(page.getByTestId("paste-body")).toContainText(
      "opened by url",
      { timeout: 20000 }
    );
    await expect(page.getByTestId("view-title")).toHaveText("Shared link");
  });

  test("a locked paste asks for the password on the direct link", async ({
    page,
  }) => {
    const { slug } = await createPaste(page, {
      title: "Locked",
      content: "secret body",
      visibility: "private",
      password: "hunter2",
    });

    await page.goto(`/p/${slug}`);
    await expect(page.getByTestId("view-password")).toBeVisible({
      timeout: 20000,
    });
    await expect(page.locator("body")).not.toContainText("secret body");

    await page.getByTestId("view-password").fill("hunter2");
    await page.getByTestId("unlock-paste").click();
    await expect(page.getByTestId("paste-body")).toContainText("secret body", {
      timeout: 20000,
    });
  });

  test("a burn paste shows its warning and is gone on reload", async ({ page }) => {
    const { slug } = await createPaste(page, {
      title: "Ephemeral",
      content: "read me once",
      burn_after: true,
    });

    await page.goto(`/p/${slug}`);
    await expect(page.getByTestId("paste-body")).toContainText("read me once", {
      timeout: 20000,
    });
    await expect(page.getByTestId("burned-banner")).toBeVisible();

    await page.reload();
    await expect(page.getByTestId("error-banner")).toBeVisible({
      timeout: 20000,
    });
    await expect(page.locator("body")).not.toContainText("read me once");
  });

  test("captures screenshots", async ({ page }) => {
    await page.request.post("/api/pastes", {
      data: {
        title: "Deploy script",
        content: [
          "#!/usr/bin/env bash",
          "set -euo pipefail",
          "",
          "APP=openforge",
          "REGION=eu-west-1",
          "",
          "echo \"building $APP for $REGION\"",
          "npm run build",
          "docker build -t \"$APP:latest\" .",
          "",
          "if [ \"$1\" = \"--push\" ]; then",
          "  docker push \"$APP:latest\"",
          "fi",
        ].join("\n"),
        syntax: "bash",
      },
    });
    await page.request.post("/api/pastes", {
      data: {
        title: "Nginx config",
        content: "server {\n  listen 80;\n  location / { proxy_pass http://app:3000; }\n}",
        syntax: "text",
      },
    });
    await page.request.post("/api/pastes", {
      data: {
        title: "Rotating secret",
        content: "this will be gone after one read",
        visibility: "unlisted",
        burn_after: true,
      },
    });

    await page.goto("/");
    await expect(page.getByTestId("paste-list")).toContainText("Deploy script", {
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    const list = await (await page.request.get("/api/pastes")).json();
    const first = list.pastes.find(
      (p: { title: string }) => p.title === "Deploy script"
    );
    await page.getByTestId(`open-${first.slug}`).click();
    await expect(page.getByTestId("paste-body")).toContainText("set -euo pipefail", {
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
