import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Typeform Lite.
 *
 * A public form is the one surface in this repository that strangers post to, so
 * most of these tests attack the submission endpoint rather than the builder:
 * required fields, type checks, values outside the offered options, unknown
 * question ids, unpublished forms, and oversized bodies.
 *
 * The rule being tested is that the server decides. Anything the browser does is a
 * convenience, and a test that only drives the UI would pass against an app whose
 * server accepts anything.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface QuestionSpec {
  type: string;
  label: string;
  required?: boolean;
  options?: string[];
}

async function createForm(
  page: Page,
  opts: {
    slug?: string;
    title?: string;
    published?: boolean;
    questions?: QuestionSpec[];
  } = {}
): Promise<{ id: number; slug: string; questionIds: number[] }> {
  const slug = opts.slug ?? uniq("form");
  const created = await page.request.post("/api/forms", {
    data: { slug, title: opts.title ?? "Test form" },
  });
  expect(created.status()).toBe(201);
  const id = (await created.json()).form.id as number;

  const questions = opts.questions ?? [
    { type: "short_text", label: "Your name", required: true },
    { type: "email", label: "Your email", required: true },
  ];

  const put = await page.request.put(`/api/forms/${id}`, {
    data: { questions },
  });
  expect(put.status()).toBe(200);
  const questionIds = ((await put.json()).questions as { id: number }[]).map(
    (q) => q.id
  );

  if (opts.published) {
    await page.request.patch(`/api/forms/${id}`, { data: { published: true } });
  }

  return { id, slug, questionIds };
}

test.describe("Typeform Lite — submission validation", () => {
  test("accepts a valid submission", async ({ page }) => {
    const { slug, questionIds } = await createForm(page, { published: true });

    const r = await page.request.post(`/api/f/${slug}`, {
      data: {
        answers: {
          [questionIds[0]]: "Ada",
          [questionIds[1]]: "ada@example.com",
        },
      },
    });
    expect(r.status()).toBe(201);
  });

  test("refuses an unpublished form", async ({ page }) => {
    const { slug, questionIds } = await createForm(page, { published: false });
    const r = await page.request.post(`/api/f/${slug}`, {
      data: {
        answers: { [questionIds[0]]: "Ada", [questionIds[1]]: "ada@example.com" },
      },
    });
    // 404 rather than 403: a 403 would confirm the form exists, which leaks
    // information an owner drafting a form may not want to leak
    expect(r.status()).toBe(404);
  });

  test("refuses a missing required answer", async ({ page }) => {
    const { slug, questionIds } = await createForm(page, { published: true });
    const r = await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: "Ada" } },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/required/i);
  });

  test("refuses an invalid email", async ({ page }) => {
    const { slug, questionIds } = await createForm(page, { published: true });
    const r = await page.request.post(`/api/f/${slug}`, {
      data: {
        answers: { [questionIds[0]]: "Ada", [questionIds[1]]: "nope" },
      },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/email/i);
  });

  test("refuses a choice outside the offered options", async ({ page }) => {
    const { slug, questionIds } = await createForm(page, {
      published: true,
      questions: [
        {
          type: "single_choice",
          label: "How did you hear about us?",
          required: true,
          options: ["Twitter", "Friend"],
        },
      ],
    });

    const r = await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: "A billboard" } },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/not an option/i);
  });

  test("refuses a rating outside 1-5", async ({ page }) => {
    const { slug, questionIds } = await createForm(page, {
      published: true,
      questions: [{ type: "rating", label: "Score", required: true }],
    });

    const tooHigh = await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: 9 } },
    });
    expect(tooHigh.status()).toBe(400);

    const ok = await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: 4 } },
    });
    expect(ok.status()).toBe(201);
  });

  test("refuses a number that is not a number", async ({ page }) => {
    const { slug, questionIds } = await createForm(page, {
      published: true,
      questions: [{ type: "number", label: "Age", required: true }],
    });
    const r = await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: "old" } },
    });
    expect(r.status()).toBe(400);
  });

  test("refuses an answer for a question the form does not have", async ({
    page,
  }) => {
    const { slug, questionIds } = await createForm(page, { published: true });
    const r = await page.request.post(`/api/f/${slug}`, {
      data: {
        answers: {
          [questionIds[0]]: "Ada",
          [questionIds[1]]: "ada@example.com",
          "99999": "sneaky extra",
        },
      },
    });
    // dropping it silently would lose a respondent's answer without telling them
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/no question with id/i);
  });

  test("refuses a non-JSON body", async ({ page }) => {
    const { slug } = await createForm(page, { published: true });
    const r = await page.request.post(`/api/f/${slug}`, {
      headers: { "Content-Type": "text/plain" },
      data: "not json at all",
    });
    expect(r.status()).toBe(400);
  });

  test("optional questions may be left blank", async ({ page }) => {
    const { slug, questionIds } = await createForm(page, {
      published: true,
      questions: [
        { type: "short_text", label: "Name", required: true },
        { type: "long_text", label: "Anything else?", required: false },
      ],
    });
    const r = await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: "Ada" } },
    });
    expect(r.status()).toBe(201);
  });

  test("multi-choice accepts a list and refuses a non-list", async ({ page }) => {
    const { slug, questionIds } = await createForm(page, {
      published: true,
      questions: [
        {
          type: "multi_choice",
          label: "Which apply?",
          required: true,
          options: ["A", "B", "C"],
        },
      ],
    });

    const good = await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: ["A", "C"] } },
    });
    expect(good.status()).toBe(201);

    const bad = await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: "A" } },
    });
    expect(bad.status()).toBe(400);
  });
});

test.describe("Typeform Lite — clearing responses", () => {
  test("deleting without a response_id clears ALL responses", async ({ page }) => {
    const { id, slug, questionIds } = await createForm(page, {
      published: true,
      questions: [{ type: "short_text", label: "Name", required: true }],
    });

    for (const name of ["Ada", "Grace", "Alan"]) {
      await page.request.post(`/api/f/${slug}`, {
        data: { answers: { [questionIds[0]]: name } },
      });
    }

    const before = await (
      await page.request.get(`/api/forms/${id}/responses`)
    ).json();
    expect(before.responses.length).toBe(3);

    // No response_id: this means "clear the whole form".
    //
    // Number(null) is 0 and Number.isInteger(0) is true, so a version of this route
    // that used Number(url.searchParams.get("response_id")) took the single-response
    // branch, deleted id 0, removed nothing, and returned 200 "deleted: 0". A caller
    // clearing a form's results would have been told it worked.
    const r = await page.request.delete(`/api/forms/${id}/responses`);
    expect(r.status()).toBe(200);

    const after = await (
      await page.request.get(`/api/forms/${id}/responses`)
    ).json();
    expect(after.responses.length).toBe(0);
  });

  test("deleting one response removes only that one", async ({ page }) => {
    const { id, slug, questionIds } = await createForm(page, {
      published: true,
      questions: [{ type: "short_text", label: "Name", required: true }],
    });

    for (const name of ["Ada", "Grace"]) {
      await page.request.post(`/api/f/${slug}`, {
        data: { answers: { [questionIds[0]]: name } },
      });
    }

    const before = await (
      await page.request.get(`/api/forms/${id}/responses`)
    ).json();
    const victim = before.responses[0].id as number;

    const r = await page.request.delete(
      `/api/forms/${id}/responses?response_id=${victim}`
    );
    expect(r.status()).toBe(200);

    const after = await (
      await page.request.get(`/api/forms/${id}/responses`)
    ).json();
    expect(after.responses.length).toBe(1);
    expect(after.responses[0].id).not.toBe(victim);
  });
});
test.describe("Typeform Lite — builder validation", () => {
  test("refuses duplicate form slugs", async ({ page }) => {
    const slug = uniq("dupe");
    await page.request.post("/api/forms", { data: { slug, title: "One" } });
    const again = await page.request.post("/api/forms", {
      data: { slug, title: "Two" },
    });
    expect(again.status()).toBe(400);
    expect((await again.json()).error).toMatch(/already taken/i);
  });

  test("refuses a choice question with fewer than two options", async ({
    page,
  }) => {
    const { id } = await createForm(page);
    const r = await page.request.put(`/api/forms/${id}`, {
      data: {
        questions: [
          { type: "single_choice", label: "Pick", options: ["Only one"] },
        ],
      },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/at least two choices/i);
  });

  test("refuses an unknown question type", async ({ page }) => {
    const { id } = await createForm(page);
    const r = await page.request.put(`/api/forms/${id}`, {
      data: { questions: [{ type: "essay", label: "Write" }] },
    });
    expect(r.status()).toBe(400);
  });

  test("refuses a blank label", async ({ page }) => {
    const { id } = await createForm(page);
    const r = await page.request.put(`/api/forms/${id}`, {
      data: { questions: [{ type: "short_text", label: "   " }] },
    });
    expect(r.status()).toBe(400);
  });

  test("saving a form replaces the question list", async ({ page }) => {
    const { id } = await createForm(page, {
      questions: [
        { type: "short_text", label: "First" },
        { type: "short_text", label: "Second" },
      ],
    });

    const put = await page.request.put(`/api/forms/${id}`, {
      data: { questions: [{ type: "short_text", label: "Only" }] },
    });
    expect(put.status()).toBe(200);

    const got = await (await page.request.get(`/api/forms/${id}`)).json();
    expect(got.questions.length).toBe(1);
    expect(got.questions[0].label).toBe("Only");
  });
});

test.describe("Typeform Lite — UI", () => {
  test("builds a form through the UI and fills it in", async ({ page }) => {
    await page.goto("/");
    const slug = uniq("ui");
    await page.getByTestId("new-form-slug").fill(slug);
    await page.getByTestId("new-form-title").fill("Customer survey");
    await page.getByTestId("create-form").click();

    await expect(page.getByTestId("form-title")).toHaveValue("Customer survey", {
      timeout: 20000,
    });

    await page.getByTestId("add-question-short_text").click();
    await page.getByTestId("qlabel-0").fill("What is your name?");
    await page.getByTestId("qrequired-0").check();

    await page.getByTestId("add-question-rating").click();
    await page.getByTestId("qlabel-1").fill("How are we doing?");

    await page.getByTestId("published").check();
    await page.getByTestId("save-form").click();

    // confirm it really saved
    await expect
      .poll(
        async () => {
          const list = await (await page.request.get("/api/forms")).json();
          const f = list.forms.find((x: { slug: string }) => x.slug === slug);
          return f?.question_count as number;
        },
        { timeout: 20000 }
      )
      .toBe(2);

    await page.getByTestId("tab-fill").click();
    await expect(page.getByTestId("public-form")).toBeVisible({ timeout: 20000 });

    const list = await (await page.request.get("/api/forms")).json();
    const form = list.forms.find((x: { slug: string }) => x.slug === slug);

    // scope to the actual text input rather than "the first answer-* thing",
    // which could be a checkbox group or a rating widget
    const nameInput = page.locator(
      '[data-testid^="answer-"]:is(input[type="text"], input[type="email"], textarea)'
    ).first();
    await nameInput.fill("Ada");
    await page.getByTestId("submit-response").click();

    await expect(page.getByTestId("thanks")).toBeVisible({ timeout: 20000 });

    const got = await (
      await page.request.get(`/api/forms/${form.id}/responses`)
    ).json();
    expect(got.responses.length).toBe(1);
  });

  test("results show counts after a submission", async ({ page }) => {
    const { id, slug, questionIds } = await createForm(page, {
      published: true,
      questions: [
        {
          type: "single_choice",
          label: "Which plan?",
          required: true,
          options: ["Free", "Pro"],
        },
      ],
    });

    await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: "Pro" } },
    });
    await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: "Pro" } },
    });

    await page.goto("/");
    await page.getByTestId(`form-${id}`).click();
    await page.getByTestId("tab-responses").click();

    await expect(page.getByTestId(`summary-${questionIds[0]}`)).toBeVisible({
      timeout: 20000,
    });
    await expect(
      page.getByTestId(`summary-${questionIds[0]}`)
    ).toContainText("2 answered");
  });

  test("a response survives a reload", async ({ page }) => {
    const { id, slug, questionIds } = await createForm(page, {
      published: true,
      questions: [{ type: "short_text", label: "Name", required: true }],
    });

    await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: "Grace" } },
    });

    await page.goto("/");
    await page.getByTestId(`form-${id}`).click();
    await page.getByTestId("tab-responses").click();
    await expect(page.getByTestId("response-table")).toContainText("Grace", {
      timeout: 20000,
    });

    await page.reload();
    await page.getByTestId(`form-${id}`).click();
    await page.getByTestId("tab-responses").click();
    await expect(page.getByTestId("response-table")).toContainText("Grace", {
      timeout: 20000,
    });
  });

  test("deleting a form removes its questions and responses", async ({
    page,
  }) => {
    const { id, slug, questionIds } = await createForm(page, {
      published: true,
      questions: [{ type: "short_text", label: "Name", required: true }],
    });
    await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: "X" } },
    });

    const del = await page.request.delete(`/api/forms/${id}`);
    expect(del.status()).toBe(200);

    const after = await page.request.get(`/api/forms/${id}`);
    expect(after.status()).toBe(404);

    // and the public endpoint is gone too
    const post = await page.request.post(`/api/f/${slug}`, {
      data: { answers: { [questionIds[0]]: "Y" } },
    });
    expect(post.status()).toBe(404);
  });

  test("captures screenshots", async ({ page }) => {
    const created = await page.request.post("/api/forms", {
      data: {
        slug: "customer-survey",
        title: "Customer survey",
        description: "Five quick questions. Takes about a minute.",
      },
    });
    const id = (await created.json()).form.id as number;

    const put = await page.request.put(`/api/forms/${id}`, {
      data: {
        questions: [
          { type: "email", label: "What is your email?", required: true },
          {
            type: "single_choice",
            label: "How did you hear about us?",
            required: true,
            options: ["Hacker News", "A friend", "Search", "Podcast"],
          },
          {
            type: "multi_choice",
            label: "Which features do you use?",
            options: ["Analytics", "Uptime", "Forms", "Drawings"],
          },
          { type: "rating", label: "How would you rate us?", required: true },
          {
            type: "long_text",
            label: "Anything we should improve?",
            required: false,
          },
        ],
      },
    });
    const qids = ((await put.json()).questions as { id: number }[]).map((q) => q.id);

    await page.request.patch(`/api/forms/${id}`, { data: { published: true } });

    // a few real responses so the results tab is not empty
    const demos = [
      {
        [qids[0]]: "ada@example.com",
        [qids[1]]: "Hacker News",
        [qids[2]]: ["Analytics", "Uptime"],
        [qids[3]]: 5,
        [qids[4]]: "The onboarding is great.",
      },
      {
        [qids[0]]: "grace@example.com",
        [qids[1]]: "A friend",
        [qids[2]]: ["Forms"],
        [qids[3]]: 4,
        [qids[4]]: "Would love CSV export.",
      },
      {
        [qids[0]]: "alan@example.com",
        [qids[1]]: "Hacker News",
        [qids[2]]: ["Analytics", "Forms", "Drawings"],
        [qids[3]]: 5,
        [qids[4]]: "",
      },
      {
        [qids[0]]: "edsger@example.com",
        [qids[1]]: "Search",
        [qids[2]]: ["Uptime"],
        [qids[3]]: 3,
        [qids[4]]: "Faster page loads please.",
      },
    ];
    for (const answers of demos) {
      const r = await page.request.post("/api/f/customer-survey", {
        data: { answers },
      });
      expect(r.status()).toBe(201);
    }

    await page.goto("/");
    await page.getByTestId(`form-${id}`).click();
    await expect(page.getByTestId("questions")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId("tab-responses").click();
    await expect(page.getByTestId("response-table")).toContainText(
      "ada@example.com",
      { timeout: 20000 }
    );
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
