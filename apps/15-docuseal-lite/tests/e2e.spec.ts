import { test, expect, Page } from "@playwright/test";

/**
 * E2E for DocuSeal Lite.
 *
 * A signature tool is only worth something if the completed document means what it
 * claims. Three rules decide that, and all three look fine in a demo while being
 * wrong in use:
 *
 *   1. An envelope is complete only when EVERY field is signed.
 *   2. A field can be signed once -- the second signature must not overwrite the
 *      first one's timestamp, which is the evidence the document exists for.
 *   3. A signer may sign only their own role's fields. Without this, a "two-party
 *      agreement" is one party's signature with two names on it.
 *
 * Tests target each rule directly, including a concurrent double-sign.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface TemplateResult {
  id: number;
}

async function createTemplate(
  page: Page,
  fields: { role: string; label: string; field_type: string }[]
): Promise<TemplateResult> {
  const r = await page.request.post("/api/templates", {
    data: {
      name: uniq("Agreement"),
      body: "This agreement is between the parties named below.",
      fields,
    },
  });
  expect(r.status()).toBe(201);
  return { id: (await r.json()).template.id as number };
}

async function createEnvelope(page: Page, templateId: number): Promise<number> {
  const r = await page.request.post("/api/envelopes", {
    data: { template_id: templateId },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).envelope.id as number;
}

async function fieldsOf(
  page: Page,
  envelopeId: number
): Promise<{ id: number; role: string; signed_at: string | null; field_type: string }[]> {
  const r = await page.request.get(`/api/envelopes?id=${envelopeId}`);
  return (await r.json()).fields;
}

test.describe("DocuSeal Lite — completion rule", () => {
  test("signing every field completes the envelope", async ({ page }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Client signature", field_type: "signature" },
      { role: "Provider", label: "Provider signature", field_type: "signature" },
    ]);
    const env = await createEnvelope(page, t.id);

    let fields = await fieldsOf(page, env);
    expect(fields.length).toBe(2);

    const first = await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[0].id, role: "Client", value: "Ada Lovelace" },
    });
    expect(first.status()).toBe(200);
    expect((await first.json()).status).toBe("pending");

    const second = await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[1].id, role: "Provider", value: "Grace Hopper" },
    });
    expect(second.status()).toBe(200);
    expect((await second.json()).status).toBe("completed");

    const detail = await (await page.request.get(`/api/envelopes?id=${env}`)).json();
    expect(detail.envelope.status).toBe("completed");
    expect(detail.envelope.completed_at).not.toBeNull();
  });

  test("one unsigned field keeps the envelope pending", async ({ page }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Sign here", field_type: "signature" },
      { role: "Client", label: "Date", field_type: "date" },
    ]);
    const env = await createEnvelope(page, t.id);

    const fields = await fieldsOf(page, env);
    await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[0].id, role: "Client", value: "Ada" },
    });

    const detail = await (await page.request.get(`/api/envelopes?id=${env}`)).json();
    expect(detail.envelope.status).toBe("pending");
    expect(detail.progress.signed).toBe(1);
    expect(detail.progress.total).toBe(2);
  });
});

test.describe("DocuSeal Lite — sign once", () => {
  test("signing a field twice is refused", async ({ page }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Sign", field_type: "signature" },
    ]);
    const env = await createEnvelope(page, t.id);
    const fields = await fieldsOf(page, env);

    const first = await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[0].id, role: "Client", value: "First Name" },
    });
    expect(first.status()).toBe(200);

    const second = await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[0].id, role: "Client", value: "Second Name" },
    });
    // 409, not a silent overwrite
    expect(second.status()).toBe(409);

    const after = await fieldsOf(page, env);
    expect(after[0].signed_at).not.toBeNull();
    const detail = await (await page.request.get(`/api/envelopes?id=${env}`)).json();
    expect(detail.fields[0].value).toBe("First Name");
  });

  test("two simultaneous signatures on one field: exactly one wins", async ({
    page,
  }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Sign", field_type: "signature" },
    ]);
    const env = await createEnvelope(page, t.id);
    const fields = await fieldsOf(page, env);

    // Both requests pass the "already signed?" check if the guard is only a read.
    // The conditional UPDATE is what makes exactly one of them win.
    const [a, b] = await Promise.all([
      page.request.post(`/api/envelopes/${env}/sign`, {
        data: { field_id: fields[0].id, role: "Client", value: "Alpha" },
      }),
      page.request.post(`/api/envelopes/${env}/sign`, {
        data: { field_id: fields[0].id, role: "Client", value: "Beta" },
      }),
    ]);

    const ok = [a, b].filter((r) => r.status() === 200);
    expect(ok.length).toBe(1);

    const after = await (await page.request.get(`/api/envelopes?id=${env}`)).json();
    expect(["Alpha", "Beta"]).toContain(after.fields[0].value);
  });
});

test.describe("DocuSeal Lite — role isolation", () => {
  test("a signer cannot sign another role's field", async ({ page }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Client signature", field_type: "signature" },
      { role: "Provider", label: "Provider signature", field_type: "signature" },
    ]);
    const env = await createEnvelope(page, t.id);
    const fields = await fieldsOf(page, env);

    // Client tries to sign the Provider's field
    const r = await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[1].id, role: "Client", value: "Sneaky" },
    });
    expect(r.status()).toBe(403);

    const after = await fieldsOf(page, env);
    expect(after[1].signed_at).toBeNull();
  });

  test("a GET filtered by role only returns that role's fields", async ({
    page,
  }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "A", field_type: "signature" },
      { role: "Provider", label: "B", field_type: "signature" },
      { role: "Witness", label: "C", field_type: "signature" },
    ]);
    const env = await createEnvelope(page, t.id);

    const r = await page.request.get(`/api/envelopes/${env}/sign?role=Client`);
    const data = await r.json();
    expect(data.fields.length).toBe(1);
    expect(data.fields[0].role).toBe("Client");
    expect(data.remaining).toBe(1);
  });
});

test.describe("DocuSeal Lite — validation and lifecycle", () => {
  test("a date field rejects a non-date", async ({ page }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Date", field_type: "date" },
    ]);
    const env = await createEnvelope(page, t.id);
    const fields = await fieldsOf(page, env);

    const bad = await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[0].id, role: "Client", value: "next tuesday" },
    });
    expect(bad.status()).toBe(400);

    // an impossible calendar date must also fail, not roll over to March
    const impossible = await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[0].id, role: "Client", value: "2026-02-31" },
    });
    expect(impossible.status()).toBe(400);

    const good = await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[0].id, role: "Client", value: "2026-02-28" },
    });
    expect(good.status()).toBe(200);
  });

  test("an empty value is refused", async ({ page }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Sign", field_type: "signature" },
    ]);
    const env = await createEnvelope(page, t.id);
    const fields = await fieldsOf(page, env);

    const r = await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[0].id, role: "Client", value: "  " },
    });
    expect(r.status()).toBe(400);
  });

  test("a declined envelope cannot be signed", async ({ page }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Sign", field_type: "signature" },
    ]);
    const env = await createEnvelope(page, t.id);
    const fields = await fieldsOf(page, env);

    await page.request.patch("/api/envelopes", {
      data: { id: env, action: "decline", reason: "terms are wrong" },
    });

    const r = await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[0].id, role: "Client", value: "Ada" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/declined/i);
  });

  test("declining is sticky even if fields get signed elsewhere", async ({
    page,
  }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Sign", field_type: "signature" },
    ]);
    const env = await createEnvelope(page, t.id);

    await page.request.patch("/api/envelopes", {
      data: { id: env, action: "decline", reason: "no" },
    });

    // the reconcile endpoint must not turn a declined envelope back into pending
    const put = await page.request.put("/api/envelopes", { data: { id: env } });
    expect((await put.json()).status).toBe("declined");
  });

  test("a template with no fields is refused", async ({ page }) => {
    const r = await page.request.post("/api/templates", {
      data: { name: "Empty", body: "text", fields: [] },
    });
    expect(r.status()).toBe(400);
  });

  test("an unknown field type is refused", async ({ page }) => {
    const r = await page.request.post("/api/templates", {
      data: {
        name: "Bad",
        body: "text",
        fields: [{ role: "Client", label: "X", field_type: "hologram" }],
      },
    });
    expect(r.status()).toBe(400);
  });

  test("a template with no body is refused", async ({ page }) => {
    const r = await page.request.post("/api/templates", {
      data: {
        name: "No body",
        body: "  ",
        fields: [{ role: "Client", label: "X", field_type: "signature" }],
      },
    });
    expect(r.status()).toBe(400);
  });

  test("signing a field from a different envelope is a 404", async ({ page }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Sign", field_type: "signature" },
    ]);
    const envA = await createEnvelope(page, t.id);
    const envB = await createEnvelope(page, t.id);
    const fieldsA = await fieldsOf(page, envA);

    // field from A, envelope B
    const r = await page.request.post(`/api/envelopes/${envB}/sign`, {
      data: { field_id: fieldsA[0].id, role: "Client", value: "Ada" },
    });
    expect(r.status()).toBe(404);
  });

  test("the audit trail records creation, signing and completion", async ({
    page,
  }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Sign", field_type: "signature" },
    ]);
    const env = await createEnvelope(page, t.id);
    const fields = await fieldsOf(page, env);

    await page.request.post(`/api/envelopes/${env}/sign`, {
      data: { field_id: fields[0].id, role: "Client", value: "Ada" },
    });

    const detail = await (await page.request.get(`/api/envelopes?id=${env}`)).json();
    const kinds = detail.events.map((e: { kind: string }) => e.kind);
    expect(kinds).toContain("created");
    expect(kinds).toContain("signed");
    expect(kinds).toContain("completed");
  });
});

test.describe("DocuSeal Lite — UI", () => {
  test("signs a two-party agreement through the UI", async ({ page }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Client signature", field_type: "signature" },
      { role: "Provider", label: "Provider signature", field_type: "signature" },
    ]);
    const env = await createEnvelope(page, t.id);

    await page.goto("/");
    await page.getByTestId(`open-envelope-${env}`).click();
    await expect(page.getByTestId("field-list")).toBeVisible({ timeout: 20000 });

    // sign as Client
    const clientField = page.locator('[data-testid^="field-"]').first();
    const clientInput = clientField.locator('[data-testid^="field-input-"]');
    await clientInput.fill("Ada Lovelace");
    await clientField.locator('[data-testid^="sign-"]').click();
    await expect(page.getByTestId("detail-status")).toHaveText("pending", {
      timeout: 20000,
    });

    // switch to Provider and sign
    await page.getByTestId("role-Provider").click();
    const providerField = page.locator('[data-testid^="field-"]').first();
    const providerInput = providerField.locator('[data-testid^="field-input-"]');
    await providerInput.fill("Grace Hopper");
    await providerField.locator('[data-testid^="sign-"]').click();

    await expect(page.getByTestId("detail-status")).toHaveText("completed", {
      timeout: 20000,
    });
    await expect(page.getByTestId("completed-banner")).toBeVisible();
  });

  test("the UI shows only the active role's fields", async ({ page }) => {
    const t = await createTemplate(page, [
      { role: "Client", label: "Client signature", field_type: "signature" },
      { role: "Provider", label: "Provider signature", field_type: "signature" },
      { role: "Provider", label: "Provider date", field_type: "date" },
    ]);
    const env = await createEnvelope(page, t.id);

    await page.goto("/");
    await page.getByTestId(`open-envelope-${env}`).click();
    await expect(page.getByTestId("field-list")).toBeVisible({ timeout: 20000 });

    await expect(page.getByTestId("my-remaining")).toHaveText("1 left for you");
    await page.getByTestId("role-Provider").click();
    await expect(page.getByTestId("my-remaining")).toHaveText("2 left for you");
  });

  test("creates a template through the UI", async ({ page }) => {
    const name = uniq("NDA");

    await page.goto("/");
    await page.getByTestId("tab-templates").click();
    await page.getByTestId("new-template").click();
    await page.getByTestId("template-name").fill(name);
    await page.getByTestId("template-body").fill("Both parties agree to keep this confidential.");
    await page.getByTestId("create-template").click();

    await expect(page.getByTestId("template-list")).toContainText(name, {
      timeout: 20000,
    });
  });

  test("captures screenshots", async ({ page }) => {
    // wipe, so the screenshot shows the app rather than the fixtures of the tests
    // above -- a screenshot is documentation
    const existing = await (
      await page.request.get("/api/templates")
    ).json();
    for (const t of existing.templates as { id: number }[]) {
      await page.request.delete(`/api/templates?id=${t.id}`);
    }

    const created = await page.request.post("/api/templates", {
      data: {
        name: "Consulting agreement",
        body: [
          "CONSULTING AGREEMENT",
          "",
          "This agreement is made between Acme Consulting (the Provider) and the",
          "undersigned client (the Client).",
          "",
          "1. Scope. The Provider will deliver the work described in the attached",
          "   statement of work.",
          "",
          "2. Payment. The Client will pay the invoiced amount within 30 days.",
          "",
          "3. Confidentiality. Neither party will disclose the other's confidential",
          "   information.",
          "",
          "4. Term. This agreement begins on the date of signature below.",
        ].join("\n"),
        fields: [
          { role: "Client", label: "Client signature", field_type: "signature" },
          { role: "Client", label: "Date signed", field_type: "date" },
          { role: "Provider", label: "Provider signature", field_type: "signature" },
          { role: "Provider", label: "Provider initials", field_type: "initials" },
        ],
      },
    });
    const templateId = (await created.json()).template.id as number;

    const envRes = await page.request.post("/api/envelopes", {
      data: { template_id: templateId, title: "Consulting agreement — Acme" },
    });
    const envId = (await envRes.json()).envelope.id as number;

    const detail = await (await page.request.get(`/api/envelopes?id=${envId}`)).json();
    const clientField = detail.fields.find((f: { role: string }) => f.role === "Client");

    // sign the Client's first field so the screenshot shows both a signed and an
    // unsigned field, which is the state that actually demonstrates the progress bar
    await page.request.post(`/api/envelopes/${envId}/sign`, {
      data: { field_id: clientField.id, role: "Client", value: "Ada Lovelace" },
    });

    await page.goto("/");
    await page.getByTestId(`open-envelope-${envId}`).click();
    await expect(page.getByTestId("field-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId("back").click();
    await page.getByTestId("tab-templates").click();
    await expect(page.getByTestId("template-list")).toBeVisible({
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
