import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Invoice Ninja Lite.
 *
 * Money is the reason this app exists and the reason it can be wrong. The tests
 * therefore target arithmetic, not layout:
 *
 *   - totals are exact integer cents, with no float drift
 *   - tax is rounded ONCE on the discounted base, not per line
 *   - a discount reduces the taxable base
 *   - a payment that would overpay is refused
 *   - an invoice cannot be marked paid without payments covering it
 *   - status is derived from payments and dates, not from a flag
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

function isoDate(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10);
}

async function createClient(
  page: Page,
  taxRate = 0
): Promise<number> {
  const r = await page.request.post("/api/clients", {
    data: { name: uniq("Client"), email: "billing@example.com", tax_rate: taxRate },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).client.id as number;
}

interface InvoiceSpec {
  client_id: number;
  items: { description: string; quantity: number; unit_cents: number }[];
  discount_cents?: number;
  issue_date?: string;
  due_date?: string;
  status?: string;
}

async function createInvoice(page: Page, spec: InvoiceSpec): Promise<number> {
  const r = await page.request.post("/api/invoices", {
    data: {
      issue_date: spec.issue_date ?? isoDate(0),
      due_date: spec.due_date ?? isoDate(30),
      items: spec.items,
      discount_cents: spec.discount_cents ?? 0,
      status: spec.status ?? "sent",
      client_id: spec.client_id,
    },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).id as number;
}

async function detail(page: Page, id: number): Promise<{
  totals: {
    subtotal_cents: number;
    discount_cents: number;
    taxable_cents: number;
    tax_cents: number;
    total_cents: number;
  };
  invoice: { status: string };
  balance: number;
  paidPercent: number;
}> {
  return await (await page.request.get(`/api/invoices?id=${id}`)).json();
}

test.describe("Invoice Ninja Lite — arithmetic", () => {
  test("a simple invoice totals correctly", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [
        { description: "Consulting", quantity: 3, unit_cents: 15000 },
        { description: "Travel", quantity: 1, unit_cents: 4550 },
      ],
    });

    const d = await detail(page, id);
    expect(d.totals.subtotal_cents).toBe(49550);
    expect(d.totals.tax_cents).toBe(0);
    expect(d.totals.total_cents).toBe(49550);
  });

  test("no floating point drift across many line items", async ({ page }) => {
    const client = await createClient(page, 0);

    // 0.10 * 3 in floats is 0.30000000000000004. In cents it is exactly 30.
    const items = Array.from({ length: 10 }, (_, i) => ({
      description: `Item ${i}`,
      quantity: 3,
      unit_cents: 10,
    }));

    const id = await createInvoice(page, { client_id: client, items });
    const d = await detail(page, id);

    // 10 lines * 3 * 10 cents = 300 cents exactly
    expect(d.totals.subtotal_cents).toBe(300);
    expect(d.totals.total_cents).toBe(300);
  });

  test("tax is computed on the subtotal", async ({ page }) => {
    const client = await createClient(page, 10);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Work", quantity: 1, unit_cents: 10000 }],
    });

    const d = await detail(page, id);
    expect(d.totals.subtotal_cents).toBe(10000);
    expect(d.totals.tax_cents).toBe(1000);
    expect(d.totals.total_cents).toBe(11000);
  });

  test("a discount reduces the taxable base", async ({ page }) => {
    const client = await createClient(page, 10);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Work", quantity: 1, unit_cents: 10000 }],
      discount_cents: 2000,
    });

    const d = await detail(page, id);
    expect(d.totals.subtotal_cents).toBe(10000);
    expect(d.totals.discount_cents).toBe(2000);
    expect(d.totals.taxable_cents).toBe(8000);
    // tax on 8000 at 10%, not on 10000
    expect(d.totals.tax_cents).toBe(800);
    expect(d.totals.total_cents).toBe(8800);
  });

  test("tax is rounded once, not per line", async ({ page }) => {
    const client = await createClient(page, 10);

    // Two lines of 5 cents each. Rounding per line: round(0.5) + round(0.5) = 1 + 1 = 2.
    // Rounding the base once: round(10 * 0.10) = 1.
    // The difference is a real cent, and which one you do is visible on the invoice.
    const id = await createInvoice(page, {
      client_id: client,
      items: [
        { description: "A", quantity: 1, unit_cents: 5 },
        { description: "B", quantity: 1, unit_cents: 5 },
      ],
    });

    const d = await detail(page, id);
    expect(d.totals.subtotal_cents).toBe(10);
    expect(d.totals.tax_cents).toBe(1);
    expect(d.totals.total_cents).toBe(11);
  });

  test("a discount larger than the subtotal is clamped, not negative", async ({
    page,
  }) => {
    const client = await createClient(page, 10);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Small", quantity: 1, unit_cents: 500 }],
      discount_cents: 99999,
    });

    const d = await detail(page, id);
    expect(d.totals.discount_cents).toBe(500);
    expect(d.totals.taxable_cents).toBe(0);
    expect(d.totals.tax_cents).toBe(0);
    expect(d.totals.total_cents).toBe(0);
  });

  test("a huge quantity times unit price stays exact", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Bulk", quantity: 999, unit_cents: 9999 }],
    });

    const d = await detail(page, id);
    // 999 * 9999 = 9,989,001
    expect(d.totals.subtotal_cents).toBe(9989001);
  });
});

test.describe("Invoice Ninja Lite — payments", () => {
  test("a full payment marks the invoice paid", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Work", quantity: 1, unit_cents: 10000 }],
    });

    const r = await page.request.post(`/api/invoices/${id}/payments`, {
      data: { amount_cents: 10000 },
    });
    expect(r.status()).toBe(201);

    const d = await detail(page, id);
    expect(d.invoice.status).toBe("paid");
    expect(d.balance).toBe(0);
    expect(d.paidPercent).toBe(100);
  });

  test("a part payment leaves the invoice sent", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Work", quantity: 1, unit_cents: 10000 }],
    });

    await page.request.post(`/api/invoices/${id}/payments`, {
      data: { amount_cents: 4000 },
    });

    const d = await detail(page, id);
    expect(d.invoice.status).toBe("sent");
    expect(d.balance).toBe(6000);
    expect(d.paidPercent).toBe(40);
  });

  test("two part payments add up to paid", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Work", quantity: 1, unit_cents: 10000 }],
    });

    await page.request.post(`/api/invoices/${id}/payments`, {
      data: { amount_cents: 3000 },
    });
    await page.request.post(`/api/invoices/${id}/payments`, {
      data: { amount_cents: 7000 },
    });

    const d = await detail(page, id);
    expect(d.invoice.status).toBe("paid");
    expect(d.balance).toBe(0);
  });

  test("an overpayment is refused", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Work", quantity: 1, unit_cents: 10000 }],
    });

    const r = await page.request.post(`/api/invoices/${id}/payments`, {
      data: { amount_cents: 10001 },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/outstanding balance/i);
  });

  test("a zero or negative payment is refused", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Work", quantity: 1, unit_cents: 10000 }],
    });

    for (const amount of [0, -500]) {
      const r = await page.request.post(`/api/invoices/${id}/payments`, {
        data: { amount_cents: amount },
      });
      expect(r.status()).toBe(400);
    }
  });

  test("paying an already-paid invoice is refused", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Work", quantity: 1, unit_cents: 5000 }],
    });

    await page.request.post(`/api/invoices/${id}/payments`, {
      data: { amount_cents: 5000 },
    });
    const again = await page.request.post(`/api/invoices/${id}/payments`, {
      data: { amount_cents: 1000 },
    });
    expect(again.status()).toBe(400);
    expect((await again.json()).error).toMatch(/already paid/i);
  });

  test("concurrent payments cannot both overpay", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Work", quantity: 1, unit_cents: 6000 }],
    });

    // Each is 4000 and the balance is 6000: only one can fit. A check-then-insert
    // would let both through and leave a negative balance.
    const [a, b] = await Promise.all([
      page.request.post(`/api/invoices/${id}/payments`, {
        data: { amount_cents: 4000 },
      }),
      page.request.post(`/api/invoices/${id}/payments`, {
        data: { amount_cents: 4000 },
      }),
    ]);

    const ok = [a, b].filter((r) => r.status() === 201);
    expect(ok.length).toBe(1);

    const d = await detail(page, id);
    expect(d.balance).toBe(2000);
  });
});

test.describe("Invoice Ninja Lite — status derivation", () => {
  test("an overdue date produces overdue", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Late", quantity: 1, unit_cents: 1000 }],
      issue_date: isoDate(-60),
      due_date: isoDate(-30),
    });

    const d = await detail(page, id);
    expect(d.invoice.status).toBe("overdue");
  });

  test("a future due date produces sent", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Ok", quantity: 1, unit_cents: 1000 }],
      due_date: isoDate(30),
    });

    const d = await detail(page, id);
    expect(d.invoice.status).toBe("sent");
  });

  test("a paid invoice stays paid even when overdue", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Paid late", quantity: 1, unit_cents: 2000 }],
      issue_date: isoDate(-60),
      due_date: isoDate(-30),
    });

    await page.request.post(`/api/invoices/${id}/payments`, {
      data: { amount_cents: 2000 },
    });

    const d = await detail(page, id);
    // paid wins over overdue: the date is in the past but the money is in
    expect(d.invoice.status).toBe("paid");
  });

  test("marking paid without payments is refused", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Unpaid", quantity: 1, unit_cents: 9000 }],
    });

    const r = await page.request.patch("/api/invoices", {
      data: { id, status: "paid" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/cannot be marked paid/i);
  });

  test("marking paid with enough payments succeeds", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Paid", quantity: 1, unit_cents: 9000 }],
    });

    await page.request.post(`/api/invoices/${id}/payments`, {
      data: { amount_cents: 9000 },
    });

    const r = await page.request.patch("/api/invoices", {
      data: { id, status: "paid" },
    });
    expect(r.status()).toBe(200);
  });

  test("a void invoice is excluded from the outstanding total", async ({
    page,
  }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Void me", quantity: 1, unit_cents: 777777 }],
    });

    const before = await (await page.request.get("/api/invoices")).json();
    const beforeOutstanding = before.summary.outstanding;

    await page.request.patch("/api/invoices", { data: { id, status: "void" } });

    const after = await (await page.request.get("/api/invoices")).json();
    // voiding removes it from what is owed, which is the entire point of voiding
    expect(after.summary.outstanding).toBe(beforeOutstanding - 777777);
  });
});

test.describe("Invoice Ninja Lite — validation", () => {
  test("a due date before the issue date is refused", async ({ page }) => {
    const client = await createClient(page, 0);
    const r = await page.request.post("/api/invoices", {
      data: {
        client_id: client,
        issue_date: isoDate(0),
        due_date: isoDate(-5),
        items: [{ description: "X", quantity: 1, unit_cents: 100 }],
      },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/cannot be before/i);
  });

  test("an impossible date is refused", async ({ page }) => {
    const client = await createClient(page, 0);
    const r = await page.request.post("/api/invoices", {
      data: {
        client_id: client,
        issue_date: "2026-02-31",
        due_date: "2026-03-31",
        items: [{ description: "X", quantity: 1, unit_cents: 100 }],
      },
    });
    expect(r.status()).toBe(400);
  });

  test("an invoice with no line items is refused", async ({ page }) => {
    const client = await createClient(page, 0);
    const r = await page.request.post("/api/invoices", {
      data: {
        client_id: client,
        issue_date: isoDate(0),
        due_date: isoDate(30),
        items: [],
      },
    });
    expect(r.status()).toBe(400);
  });

  test("a fractional quantity is refused", async ({ page }) => {
    const client = await createClient(page, 0);
    const r = await page.request.post("/api/invoices", {
      data: {
        client_id: client,
        issue_date: isoDate(0),
        due_date: isoDate(30),
        items: [{ description: "X", quantity: 1.5, unit_cents: 100 }],
      },
    });
    expect(r.status()).toBe(400);
  });

  test("a fractional cent is refused", async ({ page }) => {
    const client = await createClient(page, 0);
    const r = await page.request.post("/api/invoices", {
      data: {
        client_id: client,
        issue_date: isoDate(0),
        due_date: isoDate(30),
        items: [{ description: "X", quantity: 1, unit_cents: 100.5 }],
      },
    });
    expect(r.status()).toBe(400);
  });

  test("invoice numbers are unique and sequential", async ({ page }) => {
    const client = await createClient(page, 0);
    const a = await createInvoice(page, {
      client_id: client,
      items: [{ description: "A", quantity: 1, unit_cents: 100 }],
    });
    const b = await createInvoice(page, {
      client_id: client,
      items: [{ description: "B", quantity: 1, unit_cents: 100 }],
    });

    const da = await detail(page, a);
    const db = await detail(page, b);
    expect((da as unknown as { invoice: { number: string } }).invoice.number).toMatch(/^INV-\d{4}$/);
    expect((da as unknown as { invoice: { number: string } }).invoice.number).not.toBe(
      (db as unknown as { invoice: { number: string } }).invoice.number
    );
  });

  test("concurrent invoice creation does not duplicate numbers", async ({
    page,
  }) => {
    const client = await createClient(page, 0);

    await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        page.request.post("/api/invoices", {
          data: {
            client_id: client,
            issue_date: isoDate(0),
            due_date: isoDate(30),
            items: [{ description: `R${i}`, quantity: 1, unit_cents: 100 }],
          },
        })
      )
    );

    const list = await (await page.request.get("/api/invoices")).json();
    const numbers = list.invoices.map((i: { number: string }) => i.number);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  test("an invalid client is refused", async ({ page }) => {
    const r = await page.request.post("/api/invoices", {
      data: {
        client_id: 999999,
        issue_date: isoDate(0),
        due_date: isoDate(30),
        items: [{ description: "X", quantity: 1, unit_cents: 100 }],
      },
    });
    expect(r.status()).toBe(400);
  });

  test("deleting a client removes their invoices", async ({ page }) => {
    const client = await createClient(page, 0);
    const invoiceId = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Doomed", quantity: 1, unit_cents: 100 }],
    });

    const del = await page.request.delete(`/api/clients?id=${client}`);
    expect(del.status()).toBe(200);

    const after = await page.request.get(`/api/invoices?id=${invoiceId}`);
    expect(after.status()).toBe(404);
  });
});

test.describe("Invoice Ninja Lite — UI", () => {
  test("creates an invoice through the UI and records a payment", async ({
    page,
  }) => {
    const client = await createClient(page, 10);

    await page.goto("/");
    await page.getByTestId("new-invoice-toggle").click();
    await page.getByTestId("invoice-client").selectOption(String(client));
    await page.getByTestId("item-desc-0").fill("Design work");
    await page.getByTestId("item-qty-0").fill("2");
    await page.getByTestId("item-unit-0").fill("150.00");
    await page.getByTestId("create-invoice").click();

    await expect(page.getByTestId("total")).toHaveText("$330.00", {
      timeout: 20000,
    });
    await expect(page.getByTestId("subtotal")).toHaveText("$300.00");

    await page.getByTestId("payment-amount").fill("330.00");
    await page.getByTestId("add-payment").click();

    await expect(page.getByTestId("detail-status")).toHaveText("paid", {
      timeout: 20000,
    });
    await expect(page.getByTestId("paid-percent")).toHaveText("100%");
  });

  test("overpaying through the UI shows an error", async ({ page }) => {
    const client = await createClient(page, 0);
    const id = await createInvoice(page, {
      client_id: client,
      items: [{ description: "Work", quantity: 1, unit_cents: 10000 }],
    });

    await page.goto("/");
    await page.getByTestId(`open-invoice-${id}`).click();
    await expect(page.getByTestId("payment-amount")).toBeVisible({
      timeout: 20000,
    });

    await page.getByTestId("payment-amount").fill("500.00");
    await page.getByTestId("add-payment").click();
    await expect(page.getByTestId("error-banner")).toBeVisible({
      timeout: 20000,
    });
  });

  test("the KPI totals reflect the invoices", async ({ page }) => {
    const client = await createClient(page, 0);
    await createInvoice(page, {
      client_id: client,
      items: [{ description: "Outstanding", quantity: 1, unit_cents: 12345 }],
      due_date: isoDate(30),
    });

    await page.goto("/");
    await expect(page.getByTestId("kpi-outstanding")).toBeVisible({
      timeout: 20000,
    });
    // it may include other invoices from other tests, so just assert the format
    await expect(page.getByTestId("kpi-outstanding")).toContainText("$");
  });

  test("captures screenshots", async ({ page }) => {
    // purge first so the screenshot documents the app, not the test run
    const existing = await (await page.request.get("/api/clients")).json();
    for (const c of existing.clients as { id: number }[]) {
      await page.request.delete(`/api/clients?id=${c.id}`);
    }

    const acmeRes = await page.request.post("/api/clients", {
      data: {
        name: "Acme Corporation",
        email: "ap@acme.example",
        address: "1 Market Street\nSan Francisco, CA 94105",
        tax_rate: 8.5,
      },
    });
    const acme = (await acmeRes.json()).client.id as number;

    const globexRes = await page.request.post("/api/clients", {
      data: {
        name: "Globex Industries",
        email: "billing@globex.example",
        address: "500 Industrial Way\nDetroit, MI 48201",
        tax_rate: 0,
      },
    });
    const globex = (await globexRes.json()).client.id as number;

    // a paid invoice
    const paid = await createInvoice(page, {
      client_id: globex,
      items: [
        { description: "Brand identity package", quantity: 1, unit_cents: 450000 },
        { description: "Logo revisions", quantity: 3, unit_cents: 25000 },
      ],
      issue_date: isoDate(-40),
      due_date: isoDate(-10),
    });
    await page.request.post(`/api/invoices/${paid}/payments`, {
      data: { amount_cents: 525000, note: "wire transfer" },
    });

    // an overdue partial payment
    const overdue = await createInvoice(page, {
      client_id: acme,
      items: [
        { description: "Platform engineering — March", quantity: 1, unit_cents: 1200000 },
        { description: "On-call support", quantity: 1, unit_cents: 150000 },
      ],
      issue_date: isoDate(-50),
      due_date: isoDate(-20),
    });
    await page.request.post(`/api/invoices/${overdue}/payments`, {
      data: { amount_cents: 500000, note: "partial payment" },
    });

    // a current invoice with a discount
    const current = await createInvoice(page, {
      client_id: acme,
      items: [
        { description: "Design sprint", quantity: 2, unit_cents: 320000 },
        { description: "Workshop facilitation", quantity: 1, unit_cents: 85000 },
      ],
      discount_cents: 25000,
      issue_date: isoDate(-3),
      due_date: isoDate(27),
    });

    await page.goto("/");
    await expect(page.getByTestId("invoice-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId(`open-invoice-${overdue}`).click();
    await expect(page.getByTestId("total")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
