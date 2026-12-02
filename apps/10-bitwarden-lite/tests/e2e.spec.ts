import { test, expect, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * E2E for Bitwarden Lite.
 *
 * A password manager is only worth anything if the secrets are actually encrypted,
 * so several of these tests inspect the SQLite file directly. A test that only
 * drives the UI would pass against an app that stores passwords in plaintext and
 * base64s them for display, which is the failure mode that matters here.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

const DB_PATH = join(process.cwd(), "data", "app.db");

interface VaultHandle {
  id: number;
  master: string;
}

async function createVault(
  page: Page,
  name = uniq("vault"),
  master = "correct horse battery staple"
): Promise<VaultHandle> {
  const r = await page.request.post("/api/vaults", {
    data: { name, master },
  });
  expect(r.status()).toBe(201);
  return { id: (await r.json()).vault.id as number, master };
}

async function addItem(
  page: Page,
  v: VaultHandle,
  data: Record<string, unknown>
): Promise<number> {
  const r = await page.request.post(`/api/vaults/${v.id}/items`, {
    headers: { "x-vault-master": v.master },
    data,
  });
  expect(r.status()).toBe(201);
  return (await r.json()).id as number;
}

/**
 * Read the whole database as latin1 text, INCLUDING the write-ahead log.
 *
 * SQLite runs in WAL mode, so a row written moments ago can still live in
 * app.db-wal rather than having been checkpointed into app.db. Scanning only the
 * main file produced a false failure: the assertion that a non-secret field
 * ("GitHub") was present failed because the row was in the WAL. The encryption
 * assertions in the same test passed for the wrong reason -- the plaintext was not
 * absent, it was simply elsewhere.
 *
 * Reading both files is what actually answers "is this string anywhere on disk".
 */
function rawDatabase(): string {
  const parts = [readFileSync(DB_PATH).toString("latin1")];
  for (const suffix of ["-wal", "-shm"] as const) {
    try {
      parts.push(readFileSync(DB_PATH + suffix).toString("latin1"));
    } catch {
      // the WAL does not exist when the database has been checkpointed
    }
  }
  return parts.join("\\u0000");
}

test.describe("Bitwarden Lite — encryption", () => {
  test("a stored password is not readable in the database file", async ({
    page,
  }) => {
    const v = await createVault(page);
    const secret = "SuperSecret-" + uniq("pw");

    await addItem(page, v, {
      name: "GitHub",
      username: "ada",
      password: secret,
      url: "github.com",
      notes: "recovery codes in the safe",
    });

    const raw = rawDatabase();

    // This is the test that matters. It reads the actual SQLite file.
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain("recovery codes in the safe");
    // the non-secret fields are stored in the clear on purpose, so the list can be
    // rendered without decrypting everything
    expect(raw).toContain("GitHub");
  });

  test("the master password is not stored anywhere", async ({ page }) => {
    const master = "unique-master-" + uniq("x");
    await createVault(page, uniq("v"), master);
    const raw = rawDatabase();
    expect(raw).not.toContain(master);
  });

  test("two items with identical passwords produce different ciphertext", async ({
    page,
  }) => {
    const v = await createVault(page);
    const same = "identical-password";

    const a = await addItem(page, v, { name: "A", password: same });
    const b = await addItem(page, v, { name: "B", password: same });

    const list = await (
      await page.request.get(`/api/vaults/${v.id}/items`, {
        headers: { "x-vault-master": v.master },
      })
    ).json();

    // both decrypt to the same plaintext...
    expect(list.items.find((i: { id: number }) => i.id === a).password).toBe(same);
    expect(list.items.find((i: { id: number }) => i.id === b).password).toBe(same);

    // ...but the stored ciphertext differs, because a fresh IV is used each time.
    // Reusing an IV with the same key is the classic GCM misuse.
    const raw = rawDatabase();
    const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    const rows = db
      .prepare("SELECT password FROM items WHERE id IN (?, ?)")
      .all(a, b) as { password: string }[];
    db.close();

    expect(rows.length).toBe(2);
    expect(rows[0].password).not.toBe(rows[1].password);
    expect(raw).not.toContain(same);
  });

  test("a wrong master password is refused", async ({ page }) => {
    const v = await createVault(page);
    const r = await page.request.get(`/api/vaults/${v.id}/items`, {
      headers: { "x-vault-master": "not-the-password" },
    });
    expect(r.status()).toBe(401);
  });

  test("no master password is refused", async ({ page }) => {
    const v = await createVault(page);
    const r = await page.request.get(`/api/vaults/${v.id}/items`);
    expect(r.status()).toBe(401);
  });

  test("the vault salt and verifier are never sent to the client", async ({
    page,
  }) => {
    await createVault(page);
    const list = await (await page.request.get("/api/vaults")).json();
    const raw = JSON.stringify(list);
    expect(raw).not.toContain("salt");
    expect(raw).not.toContain("verifier");
  });

  test("a refused write does not change anything", async ({ page }) => {
    const v = await createVault(page);
    const itemId = await addItem(page, v, { name: "Kept", password: "x" });

    const r = await page.request.patch(`/api/items/${itemId}`, {
      headers: { "x-vault-master": "wrong" },
      data: { password: "hijacked" },
    });
    expect(r.status()).toBe(401);

    const list = await (
      await page.request.get(`/api/vaults/${v.id}/items`, {
        headers: { "x-vault-master": v.master },
      })
    ).json();
    expect(list.items[0].password).toBe("x");
  });
});

test.describe("Bitwarden Lite — CRUD", () => {
  test("creating, reading, updating and deleting an item", async ({ page }) => {
    const v = await createVault(page);

    const id = await addItem(page, v, {
      name: "Bank",
      username: "ada",
      password: "first-password",
    });

    let list = await (
      await page.request.get(`/api/vaults/${v.id}/items`, {
        headers: { "x-vault-master": v.master },
      })
    ).json();
    expect(list.items[0].password).toBe("first-password");

    const patch = await page.request.patch(`/api/items/${id}`, {
      headers: { "x-vault-master": v.master },
      data: { password: "second-password" },
    });
    expect(patch.status()).toBe(200);

    list = await (
      await page.request.get(`/api/vaults/${v.id}/items`, {
        headers: { "x-vault-master": v.master },
      })
    ).json();
    expect(list.items[0].password).toBe("second-password");

    const del = await page.request.delete(`/api/items/${id}`, {
      headers: { "x-vault-master": v.master },
    });
    expect(del.status()).toBe(200);

    list = await (
      await page.request.get(`/api/vaults/${v.id}/items`, {
        headers: { "x-vault-master": v.master },
      })
    ).json();
    expect(list.items.length).toBe(0);
  });

  test("notes are encrypted too, not just passwords", async ({ page }) => {
    const v = await createVault(page);
    const note = "the safe code is " + uniq("1234");
    await addItem(page, v, { name: "Safe", password: "p", notes: note });

    expect(rawDatabase()).not.toContain(note);

    const list = await (
      await page.request.get(`/api/vaults/${v.id}/items`, {
        headers: { "x-vault-master": v.master },
      })
    ).json();
    expect(list.items[0].notes).toBe(note);
  });

  test("a short master password is refused", async ({ page }) => {
    const r = await page.request.post("/api/vaults", {
      data: { name: "weak", master: "short" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/at least 8/i);
  });

  test("an item with no name is refused", async ({ page }) => {
    const v = await createVault(page);
    const r = await page.request.post(`/api/vaults/${v.id}/items`, {
      headers: { "x-vault-master": v.master },
      data: { password: "x" },
    });
    expect(r.status()).toBe(400);
  });
});

test.describe("Bitwarden Lite — UI", () => {
  test("unlocks with the right password and shows items", async ({ page }) => {
    const v = await createVault(page);
    await addItem(page, v, {
      name: "GitHub",
      username: "ada",
      password: "s3cret",
    });

    await page.goto("/");
    await page.getByTestId(`vault-${v.id}`).click();
    await page.getByTestId("master-input").fill(v.master);
    await page.getByTestId("unlock").click();

    await expect(page.getByTestId("item-list")).toContainText("GitHub", {
      timeout: 20000,
    });
    await expect(page.getByTestId("item-count")).toHaveText("1 item");
  });

  test("a wrong password shows an error and stays locked", async ({ page }) => {
    const v = await createVault(page);
    await addItem(page, v, { name: "Hidden", password: "x" });

    await page.goto("/");
    await page.getByTestId(`vault-${v.id}`).click();
    await page.getByTestId("master-input").fill("definitely wrong");
    await page.getByTestId("unlock").click();

    await expect(page.getByTestId("error-banner")).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByTestId("unlock")).toBeVisible();
    await expect(page.getByTestId("item-list")).toHaveCount(0);
  });

  test("a password is masked until revealed", async ({ page }) => {
    const v = await createVault(page);
    const itemId = await addItem(page, v, {
      name: "Masked",
      password: "visible-only-on-demand",
    });

    await page.goto("/");
    await page.getByTestId(`vault-${v.id}`).click();
    await page.getByTestId("master-input").fill(v.master);
    await page.getByTestId("unlock").click();
    await expect(page.getByTestId(`item-${itemId}`)).toBeVisible({
      timeout: 20000,
    });

    await expect(page.getByTestId(`item-${itemId}`)).not.toContainText(
      "visible-only-on-demand"
    );

    await page.getByTestId(`reveal-${itemId}`).click();
    await expect(page.getByTestId(`item-${itemId}`)).toContainText(
      "visible-only-on-demand"
    );
  });

  test("adds an item through the UI and it persists", async ({ page }) => {
    const v = await createVault(page);

    await page.goto("/");
    await page.getByTestId(`vault-${v.id}`).click();
    await page.getByTestId("master-input").fill(v.master);
    await page.getByTestId("unlock").click();
    await expect(page.getByTestId("new-item")).toBeVisible({ timeout: 20000 });

    await page.getByTestId("new-item").click();
    await page.getByTestId("draft-name").fill("Proton Mail");
    await page.getByTestId("draft-username").fill("ada@proton.me");
    await page.getByTestId("draft-password").fill("a-very-long-password-here");
    await page.getByTestId("draft-url").fill("mail.proton.me");
    await page.getByTestId("save-item").click();

    await expect(page.getByTestId("item-list")).toContainText("Proton Mail", {
      timeout: 20000,
    });

    // and the secret really made it into the database encrypted
    expect(rawDatabase()).not.toContain("a-very-long-password-here");

    await page.reload();
    await page.getByTestId(`vault-${v.id}`).click();
    await page.getByTestId("master-input").fill(v.master);
    await page.getByTestId("unlock").click();
    await expect(page.getByTestId("item-list")).toContainText("Proton Mail", {
      timeout: 20000,
    });
  });

  test("locking hides everything again", async ({ page }) => {
    const v = await createVault(page);
    await addItem(page, v, { name: "Secret", password: "x" });

    await page.goto("/");
    await page.getByTestId(`vault-${v.id}`).click();
    await page.getByTestId("master-input").fill(v.master);
    await page.getByTestId("unlock").click();
    await expect(page.getByTestId("item-list")).toContainText("Secret", {
      timeout: 20000,
    });

    await page.getByTestId("lock").click();
    await expect(page.getByTestId("item-list")).toHaveCount(0);
    await expect(page.getByTestId("master-input")).toBeVisible();
  });

  test("captures screenshots", async ({ page }) => {
    const created = await page.request.post("/api/vaults", {
      data: { name: "Personal", master: "demo master password" },
    });
    const id = (await created.json()).vault.id as number;
    const headers = { "x-vault-master": "demo master password" };

    const demo = [
      { kind: "login", name: "GitHub", username: "ada@example.com", password: "gh_9f3kL2mQ8vX", url: "github.com" },
      { kind: "login", name: "Fastmail", username: "ada@example.com", password: "correct-horse-battery-99", url: "app.fastmail.com" },
      { kind: "login", name: "AWS root", username: "root-account", password: "Zx8!pQ2#wL5@nR7", url: "console.aws.amazon.com" },
      { kind: "card", name: "Visa ending 4242", username: "ada", password: "4111111111111111", notes: "expires 09/29" },
      { kind: "note", name: "Wifi at home", username: "", password: "short", notes: "the password is on the router" },
    ];
    for (const d of demo) {
      const r = await page.request.post(`/api/vaults/${id}/items`, {
        headers,
        data: d,
      });
      expect(r.status()).toBe(201);
    }

    await page.goto("/");
    await page.getByTestId(`vault-${id}`).click();
    await page.getByTestId("master-input").fill("demo master password");
    await page.getByTestId("unlock").click();
    await expect(page.getByTestId("item-count")).toHaveText("5 items", {
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: the add form with the strength meter, which is the part that
    // shows the app is doing something with the password rather than storing it
    await page.getByTestId("new-item").click();
    await page.getByTestId("draft-name").fill("New account");
    await page.getByTestId("draft-password").fill("Tr0ub4dor&3-Extra-Long");
    await expect(page.getByTestId("strength-bar")).toBeVisible({
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
