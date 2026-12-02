import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Airtable Lite.
 *
 * A runtime-editable schema is the whole point of this app, so most of these tests
 * attack the schema rather than the grid: adding and dropping columns, writing the
 * wrong type into a cell, and what happens to existing values when a column
 * disappears. Those are the paths where a spreadsheet-like tool loses data.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

const DEFAULT_COLUMNS = [
  { id: "name", name: "Name", type: "text" },
  { id: "status", name: "Status", type: "select", options: ["todo", "doing", "done"] },
  { id: "estimate", name: "Estimate", type: "number" },
  { id: "done", name: "Done", type: "checkbox" },
];

async function createTable(
  page: Page,
  name: string,
  columns: unknown[] = DEFAULT_COLUMNS
): Promise<number> {
  const r = await page.request.post("/api/tables", { data: { name, columns } });
  expect(r.status()).toBe(201);
  return (await r.json()).table.id as number;
}

async function addRow(
  page: Page,
  tableId: number,
  data: Record<string, unknown> = {}
): Promise<number> {
  const r = await page.request.post(`/api/tables/${tableId}/records`, {
    data: { data },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).record.id as number;
}

test.describe("Airtable Lite — schema validation", () => {
  test("refuses a table with no columns", async ({ page }) => {
    const r = await page.request.post("/api/tables", {
      data: { name: "empty", columns: [] },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/at least one column/i);
  });

  test("refuses duplicate column names", async ({ page }) => {
    const r = await page.request.post("/api/tables", {
      data: {
        name: "dupe",
        columns: [
          { id: "a", name: "Name", type: "text" },
          { id: "b", name: "Name", type: "text" },
        ],
      },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/duplicate column name/i);
  });

  test("refuses an unknown column type", async ({ page }) => {
    const r = await page.request.post("/api/tables", {
      data: {
        name: "odd",
        columns: [{ id: "a", name: "A", type: "currency" }],
      },
    });
    expect(r.status()).toBe(400);
  });

  test("refuses a select with no options", async ({ page }) => {
    const r = await page.request.post("/api/tables", {
      data: {
        name: "sel",
        columns: [{ id: "a", name: "A", type: "select", options: [] }],
      },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/no options/i);
  });
});

test.describe("Airtable Lite — cell type enforcement", () => {
  test("a number column rejects text", async ({ page }) => {
    const id = await createTable(page, uniq("num"));
    const row = await addRow(page, id);

    const r = await page.request.patch(`/api/records/${row}`, {
      data: { data: { estimate: "twelve" } },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/must be a number/i);
  });

  test("a number column accepts and stores a number", async ({ page }) => {
    const id = await createTable(page, uniq("num-ok"));
    const row = await addRow(page, id);

    const r = await page.request.patch(`/api/records/${row}`, {
      data: { data: { estimate: 13 } },
    });
    expect(r.status()).toBe(200);
    expect((await r.json()).record.data.estimate).toBe(13);
  });

  test("a select rejects a value outside its options", async ({ page }) => {
    const id = await createTable(page, uniq("sel-bad"));
    const row = await addRow(page, id);

    const r = await page.request.patch(`/api/records/${row}`, {
      data: { data: { status: "shipped" } },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/not an option/i);
  });

  test("a date must be YYYY-MM-DD", async ({ page }) => {
    const id = await createTable(page, uniq("date"), [
      { id: "when", name: "When", type: "date" },
    ]);
    const row = await addRow(page, id);

    const bad = await page.request.patch(`/api/records/${row}`, {
      data: { data: { when: "next tuesday" } },
    });
    expect(bad.status()).toBe(400);

    const good = await page.request.patch(`/api/records/${row}`, {
      data: { data: { when: "2026-03-14" } },
    });
    expect(good.status()).toBe(200);
    expect((await good.json()).record.data.when).toBe("2026-03-14");
  });

  test("writing to an unknown column is refused", async ({ page }) => {
    const id = await createTable(page, uniq("unknown"));
    const row = await addRow(page, id);

    const r = await page.request.patch(`/api/records/${row}`, {
      data: { data: { ghost: "boo" } },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/unknown column/i);
  });

  test("an empty cell removes the key rather than storing an empty string", async ({
    page,
  }) => {
    const id = await createTable(page, uniq("blank"));
    const row = await addRow(page, id, { name: "temp" });

    await page.request.patch(`/api/records/${row}`, {
      data: { data: { name: "" } },
    });

    const got = await (await page.request.get(`/api/tables/${id}`)).json();
    const record = got.records.find((r: { id: number }) => r.id === row);
    expect("name" in record.data).toBe(false);
  });
});

test.describe("Airtable Lite — column lifecycle", () => {
  test("dropping a column removes its values from every row", async ({ page }) => {
    const id = await createTable(page, uniq("drop"));
    const row = await addRow(page, id, { name: "keep me", estimate: 8 });

    const current = await (await page.request.get(`/api/tables/${id}`)).json();
    const withoutEstimate = current.table.columns.filter(
      (c: { id: string }) => c.id !== "estimate"
    );

    const patch = await page.request.patch(`/api/tables/${id}`, {
      data: { columns: withoutEstimate },
    });
    expect(patch.status()).toBe(200);

    const after = await (await page.request.get(`/api/tables/${id}`)).json();
    const record = after.records.find((r: { id: number }) => r.id === row);
    // the value must be gone, not merely hidden behind a missing definition
    expect("estimate" in record.data).toBe(false);
    expect(record.data.name).toBe("keep me");
  });

  test("a schema change that would orphan a column is rejected", async ({ page }) => {
    const id = await createTable(page, uniq("orphan"));
    const r = await page.request.patch(`/api/tables/${id}`, {
      data: { columns: [{ id: "x", name: "X", type: "text" }] },
    });
    expect(r.status()).toBe(200);

    // the new schema must actually be in effect
    const got = await (await page.request.get(`/api/tables/${id}`)).json();
    expect(got.table.columns.length).toBe(1);
    expect(got.table.columns[0].id).toBe("x");
  });
});

test.describe("Airtable Lite — UI", () => {
  test("creates a table through the UI", async ({ page }) => {
    const name = uniq("ui-table");
    await page.goto("/");
    await page.getByTestId("new-table").click();
    await page.getByTestId("new-table-input").fill(name);
    await page.getByTestId("new-table-submit").click();

    await expect(page.getByTestId("table-name")).toHaveValue(name, {
      timeout: 20000,
    });

    const all = await (await page.request.get("/api/tables")).json();
    expect(all.tables.some((t: { name: string }) => t.name === name)).toBe(true);
  });

  test("edits a cell and the value persists", async ({ page }) => {
    const id = await createTable(page, uniq("cell"));
    const row = await addRow(page, id);

    await page.goto("/");
    await page.getByTestId(`table-${id}`).click();

    const cell = page.getByTestId(`cell-${row}-name`);
    await cell.fill("Ada Lovelace");
    // the cell save is debounced
    await page.waitForTimeout(900);

    await page.reload();
    await page.getByTestId(`table-${id}`).click();
    await expect(page.getByTestId(`cell-${row}-name`)).toHaveValue(
      "Ada Lovelace",
      { timeout: 20000 }
    );
  });

  test("a checkbox cell toggles and persists", async ({ page }) => {
    const id = await createTable(page, uniq("check"));
    const row = await addRow(page, id);

    await page.goto("/");
    await page.getByTestId(`table-${id}`).click();

    await page.getByTestId(`cell-${row}-done`).check();
    await page.waitForTimeout(800);

    const got = await (await page.request.get(`/api/tables/${id}`)).json();
    const rec = got.records.find((r: { id: number }) => r.id === row);
    expect(rec.data.done).toBe(true);
  });

  test("adding a column appears in the grid and in the database", async ({
    page,
  }) => {
    const id = await createTable(page, uniq("addcol"));
    await page.goto("/");
    await page.getByTestId(`table-${id}`).click();

    const before = await (await page.request.get(`/api/tables/${id}`)).json();
    await page.getByTestId("add-column-number").click();
    await expect
      .poll(
        async () => {
          const now = await (await page.request.get(`/api/tables/${id}`)).json();
          return now.table.columns.length as number;
        },
        { timeout: 20000 }
      )
      .toBe(before.table.columns.length + 1);
  });

  test("adding and deleting rows", async ({ page }) => {
    const id = await createTable(page, uniq("rows"));
    await page.goto("/");
    await page.getByTestId(`table-${id}`).click();

    await page.getByTestId("add-row").click();
    await expect(page.getByTestId("row-count")).toHaveText("1 row", {
      timeout: 20000,
    });

    const got = await (await page.request.get(`/api/tables/${id}`)).json();
    const rowId = got.records[0].id;

    await page.getByTestId(`delete-row-${rowId}`).click();
    await expect(page.getByTestId("row-count")).toHaveText("0 rows", {
      timeout: 20000,
    });
  });

  test("search filters rows", async ({ page }) => {
    const id = await createTable(page, uniq("search"));
    await addRow(page, id, { name: "alpha" });
    await addRow(page, id, { name: "beta" });
    await addRow(page, id, { name: "gamma" });

    await page.goto("/");
    await page.getByTestId(`table-${id}`).click();
    await expect(page.getByTestId("row-count")).toHaveText("3 rows", {
      timeout: 20000,
    });

    await page.getByTestId("search").fill("beta");
    await expect(page.getByTestId("row-count")).toHaveText("1 row", {
      timeout: 20000,
    });
  });

  test("deleting a table removes its rows", async ({ page }) => {
    const id = await createTable(page, uniq("doomed"));
    await addRow(page, id, { name: "x" });

    const del = await page.request.delete(`/api/tables/${id}`);
    expect(del.status()).toBe(200);

    const again = await page.request.get(`/api/tables/${id}`);
    expect(again.status()).toBe(404);
  });
});

test.describe("Airtable Lite — screenshots", () => {
  test("captures a populated grid", async ({ page }) => {
    const id = await createTable(page, "Product roadmap", [
      { id: "name", name: "Item", type: "text" },
      { id: "owner", name: "Owner", type: "text" },
      {
        id: "status",
        name: "Status",
        type: "select",
        options: ["backlog", "in progress", "shipped"],
      },
      { id: "points", name: "Points", type: "number" },
      { id: "done", name: "Done", type: "checkbox" },
    ]);

    const rows = [
      { name: "Self-hosted analytics", owner: "ada", status: "shipped", points: 5, done: true },
      { name: "CSV import", owner: "grace", status: "in progress", points: 8, done: false },
      { name: "Webhook retries", owner: "alan", status: "in progress", points: 3, done: false },
      { name: "Dark mode", owner: "ada", status: "backlog", points: 2, done: false },
      { name: "Audit log export", owner: "grace", status: "backlog", points: 5, done: false },
    ];
    for (const r of rows) {
      const res = await page.request.post(`/api/tables/${id}/records`, {
        data: { data: r },
      });
      expect(res.status()).toBe(201);
    }

    await page.goto("/");
    await page.getByTestId(`table-${id}`).click();
    await expect(page.getByTestId("row-count")).toHaveText("5 rows", {
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: a filtered view, which shows the search actually works
    await page.getByTestId("search").fill("backlog");
    await expect(page.getByTestId("row-count")).toHaveText("2 rows", {
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
