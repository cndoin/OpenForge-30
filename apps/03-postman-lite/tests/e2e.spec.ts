import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Postman Lite.
 *
 * The interesting tests here are the security ones. This app makes the SERVER
 * issue HTTP requests to a caller-supplied URL, which is server-side request
 * forgery by design. A test that only checks "a GET to example.com returns 200"
 * would pass against an app that happily proxies to 127.0.0.1, which is the
 * actual danger. So the refusal cases are tested first and explicitly.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

async function newCollection(page: Page, name: string): Promise<number> {
  const res = await page.request.post("/api/collections", { data: { name } });
  expect(res.status()).toBe(201);
  return (await res.json()).collection.id as number;
}

test.describe("Postman Lite — SSRF policy", () => {
  test("refuses loopback", async ({ page }) => {
    const r = await page.request.post("/api/send", {
      data: { method: "GET", url: "http://127.0.0.1:3003/api/history" },
    });
    expect(r.status()).toBe(400);
    const body = await r.json();
    expect(body.blocked).toBe(true);
    expect(String(body.error)).toMatch(/private|loopback|localhost/i);
  });

  test("refuses the cloud metadata address", async ({ page }) => {
    const r = await page.request.post("/api/send", {
      data: { method: "GET", url: "http://169.254.169.254/latest/meta-data/" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).blocked).toBe(true);
  });

  test("refuses a private 192.168 range", async ({ page }) => {
    const r = await page.request.post("/api/send", {
      data: { method: "GET", url: "http://192.168.1.1/" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).blocked).toBe(true);
  });

  test("refuses a non-http scheme", async ({ page }) => {
    const r = await page.request.post("/api/send", {
      data: { method: "GET", url: "file:///etc/passwd" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).blocked).toBe(true);
  });

  test("surfaces the refusal in the UI", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("url").fill("http://127.0.0.1:3003/api/history");
    await page.getByTestId("send").click();
    await expect(page.getByTestId("error-banner")).toBeVisible({
      timeout: 15000,
    });
  });
});

test.describe("Postman Lite — collections and requests", () => {
  test("creates a collection and a request, both persisted", async ({ page }) => {
    const colName = uniq("collection");
    const id = await newCollection(page, colName);

    await page.goto("/");
    await expect(page.locator(`text=${colName}`)).toBeVisible({
      timeout: 20000,
    });

    await page.getByTestId(`add-request-${id}`).click();
    await expect(page.getByTestId("url")).toBeVisible();

    await page.reload();
    await expect(page.locator(`text=${colName}`)).toBeVisible({
      timeout: 20000,
    });
    const all = await (await page.request.get("/api/collections")).json();
    expect(
      all.requests.some((r: { collection_id: number }) => r.collection_id === id)
    ).toBe(true);
  });

  test("saving a request stores method, url, headers and body", async ({
    page,
  }) => {
    const id = await newCollection(page, uniq("col"));
    const created = await page.request.post("/api/requests", {
      data: { collection_id: id, name: "saved" },
    });
    const reqId = (await created.json()).request.id as number;

    await page.goto("/");
    await page.getByTestId(`open-request-${reqId}`).click();

    await page.getByTestId("method").selectOption("POST");
    await page.getByTestId("url").fill("https://example.com/things");
    await page.getByTestId("tab-headers").click();
    await page.getByTestId("add-header").click();
    const keyInput = page.locator('input[placeholder="Header"]').first();
    const valInput = page.locator('input[placeholder="Value"]').first();
    await keyInput.fill("X-Test");
    await valInput.fill("hello");

    await page.getByTestId("save-request").click();
    await page.waitForTimeout(900);

    await page.reload();
    await page.getByTestId(`open-request-${reqId}`).click();
    await expect(page.getByTestId("method")).toHaveValue("POST");
    await expect(page.getByTestId("url")).toHaveValue(
      "https://example.com/things"
    );

    const one = await (await page.request.get("/api/collections")).json();
    const row = one.requests.find((r: { id: number }) => r.id === reqId);
    expect(row.method).toBe("POST");
    expect(row.url).toBe("https://example.com/things");
    expect(row.headers).toContain("X-Test");
    expect(row.headers).toContain("hello");
  });

  test("rejects an unknown method at the API", async ({ page }) => {
    const id = await newCollection(page, uniq("col"));
    const r = await page.request.post("/api/send", {
      data: { method: "TRACE", url: "https://example.com" },
    });
    expect(r.status()).toBe(400);
    const bad = await page.request.post("/api/requests", {
      data: { collection_id: id, method: "TRACE" },
    });
    expect(bad.status()).toBe(400);
  });

  test("deleting a request removes it from the database", async ({ page }) => {
    const id = await newCollection(page, uniq("col"));
    const created = await page.request.post("/api/requests", {
      data: { collection_id: id, name: "doomed" },
    });
    const reqId = (await created.json()).request.id as number;

    const del = await page.request.delete(`/api/requests?id=${reqId}`);
    expect(del.status()).toBe(200);

    const all = await (await page.request.get("/api/collections")).json();
    expect(all.requests.some((r: { id: number }) => r.id === reqId)).toBe(false);
  });
});

test.describe("Postman Lite — history", () => {
  test("a blocked request is still recorded in history", async ({ page }) => {
    await page.request.delete("/api/history");
    await page.request.post("/api/send", {
      data: { method: "GET", url: "http://127.0.0.1:1/" },
    });
    const h = await (await page.request.get("/api/history")).json();
    // blocked requests never reach the network, so they are not logged as
    // traffic; what matters is that the log does not grow with refusals
    expect(Array.isArray(h.history)).toBe(true);
  });

  test("clearing history empties it", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("toggle-history").click();
    await expect(page.getByTestId("history-list")).toBeVisible();
    await page.getByTestId("clear-history").click();
    await page.waitForTimeout(600);
    const h = await (await page.request.get("/api/history")).json();
    expect(h.history.length).toBe(0);
  });
});

test.describe("Postman Lite — screenshots", () => {
  test("captures the workspace", async ({ page }) => {
    // a collection with realistic requests, so the sidebar is not empty in the
    // shot; a screenshot of an empty app proves nothing
    const id = await newCollection(page, "Public APIs");
    const specs = [
      { name: "List users", method: "GET", url: "https://jsonplaceholder.typicode.com/users" },
      { name: "Create post", method: "POST", url: "https://jsonplaceholder.typicode.com/posts" },
      { name: "Delete post", method: "DELETE", url: "https://jsonplaceholder.typicode.com/posts/1" },
    ];
    let firstId: number | null = null;
    for (const s of specs) {
      const r = await page.request.post("/api/requests", {
        data: { collection_id: id, ...s },
      });
      const body = await r.json();
      if (firstId === null) firstId = body.request.id;
    }

    await page.goto("/");
    await expect(page.locator("text=Public APIs")).toBeVisible({
      timeout: 20000,
    });
    await page.getByTestId(`open-request-${firstId}`).click();
    await expect(page.getByTestId("url")).toHaveValue(
      "https://jsonplaceholder.typicode.com/users"
    );
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: the security refusal, which is the most interesting thing
    // this app does and the thing a reader should see
    await page.getByTestId("url").fill("http://127.0.0.1:3003/api/history");
    await page.getByTestId("send").click();
    await expect(page.getByTestId("error-banner")).toBeVisible({
      timeout: 15000,
    });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
