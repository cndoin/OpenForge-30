import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Strawpoll Lite.
 *
 * Collecting votes is trivial. DISPLAYING them honestly is not, and that is where the
 * tests are:
 *
 *   - percentages must sum to exactly 100. Round each independently and a five-option
 *     poll totals 98 or 102, and a reader who adds the column up sees a poll that is
 *     provably wrong. Largest-remainder apportionment fixes it, and it is asserted.
 *   - a poll with no votes has no percentages. "0%" everywhere is a claim.
 *   - a multi-select poll must report BALLOTS as well as selections, or 40 people
 *     choosing 3 options each reads as "120 votes".
 *   - one ballot per voter is enforced by a UNIQUE index, not by a SELECT.
 *   - a tie is an outcome, not a winner.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

async function purge(page: Page) {
  const data = await (await page.request.get("/api/polls")).json();
  for (const p of (data.polls ?? []) as { slug: string }[]) {
    await page.request.delete(`/api/polls?slug=${encodeURIComponent(p.slug)}`);
  }
}

test.beforeEach(async ({ page }) => {
  await purge(page);
});

async function createPoll(
  page: Page,
  opts: { question?: string; options?: string[]; multi?: boolean } = {}
) {
  const r = await page.request.post("/api/polls", {
    data: {
      question: opts.question ?? uniq("Question"),
      options: opts.options ?? ["A", "B", "C"],
      multi: opts.multi ?? false,
    },
  });
  expect(r.status()).toBe(201);
  const data = await r.json();
  return data as {
    poll: { slug: string; multi: number; closed: number };
    options: { id: number; label: string }[];
    result: {
      options: { option_id: number; label: string; votes: number; percent: number }[];
      ballots: number;
      total_votes: number;
      has_votes: boolean;
    };
  };
}

async function vote(page: Page, slug: string, voter: string, optionIds: number[]) {
  return await page.request.post("/api/vote", {
    data: { slug, voter, option_ids: optionIds },
  });
}

async function detail(page: Page, slug: string) {
  const r = await page.request.get(`/api/polls?slug=${encodeURIComponent(slug)}`);
  expect(r.status()).toBe(200);
  return await r.json();
}

/**
 * Sum percentages as INTEGER tenths.
 *
 * 33.3 + 33.3 + 33.4 evaluates to 99.99999999999999 in IEEE 754. The apportionment is
 * exact -- it works in whole tenths of a percent -- so the guarantee is that the
 * tenths sum to 1000, not that the floats sum to 100. Summing the floats tests the
 * test's arithmetic rather than the algorithm's.
 */
function sumTenths(options: { percent: number }[]): number {
  return options.reduce((n, o) => n + Math.round(o.percent * 10), 0);
}

test.describe("Strawpoll Lite — percentage arithmetic", () => {
  test("three equal options sum to exactly 100", async ({ page }) => {
    const created = await createPoll(page, { options: ["A", "B", "C"] });
    const slug = created.poll.slug;
    const ids = created.options.map((o) => o.id);

    // 1 vote each: 33.333% each, which naive rounding turns into 99.9 or 100.2
    for (let i = 0; i < 3; i++) {
      const r = await vote(page, slug, `v${i}`, [ids[i]]);
      expect(r.status()).toBe(201);
    }

    const data = await detail(page, slug);
    expect(sumTenths(data.result.options)).toBe(1000);
  });

  test("seven equal options still sum to exactly 100", async ({ page }) => {
    const labels = ["A", "B", "C", "D", "E", "F", "G"];
    const created = await createPoll(page, { options: labels });
    const slug = created.poll.slug;
    const ids = created.options.map((o) => o.id);

    // 1/7 is 14.2857%. Seven of those round independently to 98 or 105.
    for (let i = 0; i < 7; i++) {
      await vote(page, slug, `v${i}`, [ids[i]]);
    }

    const data = await detail(page, slug);
    expect(sumTenths(data.result.options)).toBe(1000);
  });

  test("uneven counts still sum to exactly 100", async ({ page }) => {
    const created = await createPoll(page, { options: ["A", "B", "C"] });
    const slug = created.poll.slug;
    const [a, b, c] = created.options.map((o) => o.id);

    // 1 / 1 / 1 / 3 for A, 1 for B, 0 for C
    for (const [i, id] of [a, a, a, b].entries()) {
      await vote(page, slug, `v${i}`, [id]);
    }

    const data = await detail(page, slug);
    expect(sumTenths(data.result.options)).toBe(1000);

    const byLabel = new Map(
      data.result.options.map((o: { label: string; percent: number }) => [
        o.label,
        o.percent,
      ])
    );
    expect(byLabel.get("A")).toBe(75);
    expect(byLabel.get("B")).toBe(25);
    expect(byLabel.get("C")).toBe(0);
  });

  test("a hundred votes across six options sum to exactly 100", async ({ page }) => {
    const created = await createPoll(page, {
      options: ["A", "B", "C", "D", "E", "F"],
    });
    const slug = created.poll.slug;
    const ids = created.options.map((o) => o.id);

    // 37 / 25 / 13 / 11 / 8 / 6 -- awkward on purpose
    const distribution = [37, 25, 13, 11, 8, 6];
    let voter = 0;
    for (let i = 0; i < ids.length; i++) {
      for (let n = 0; n < distribution[i]; n++) {
        const r = await vote(page, slug, `v${voter++}`, [ids[i]]);
        expect(r.status()).toBe(201);
      }
    }

    const data = await detail(page, slug);
    expect(sumTenths(data.result.options)).toBe(1000);
    expect(data.result.ballots).toBe(100);
  });

  test("a poll with no votes reports no result rather than 0% everywhere", async ({
    page,
  }) => {
    const created = await createPoll(page);
    const data = await detail(page, created.poll.slug);

    expect(data.result.has_votes).toBe(false);
    expect(data.result.ballots).toBe(0);
    // every percent is 0, but the flag is what the UI uses to avoid claiming "0%"
    expect(data.result.options.every((o: { percent: number }) => o.percent === 0)).toBe(
      true
    );
  });
});

test.describe("Strawpoll Lite — one ballot per voter", () => {
  test("a second vote from the same voter is refused", async ({ page }) => {
    const created = await createPoll(page);
    const slug = created.poll.slug;
    const [a, b] = created.options.map((o) => o.id);

    const first = await vote(page, slug, "voter-1", [a]);
    expect(first.status()).toBe(201);

    const second = await vote(page, slug, "voter-1", [b]);
    expect(second.status()).toBe(409);
    expect((await second.json()).duplicate).toBe(true);

    const data = await detail(page, slug);
    expect(data.result.ballots).toBe(1);
  });

  test("concurrent votes from one voter count once", async ({ page }) => {
    const created = await createPoll(page);
    const slug = created.poll.slug;
    const [a] = created.options.map((o) => o.id);

    // All three pass the SELECT-then-INSERT check. The UNIQUE index on
    // (poll_id, voter) is what makes exactly one of them count.
    const results = await Promise.all([
      vote(page, slug, "racer", [a]),
      vote(page, slug, "racer", [a]),
      vote(page, slug, "racer", [a]),
    ]);

    const accepted = results.filter((r) => r.status() === 201);
    expect(accepted.length).toBe(1);

    const data = await detail(page, slug);
    expect(data.result.ballots).toBe(1);
    expect(data.result.options[0].votes).toBe(1);
  });

  test("different voters each count", async ({ page }) => {
    const created = await createPoll(page);
    const slug = created.poll.slug;
    const [a] = created.options.map((o) => o.id);

    await vote(page, slug, "alice", [a]);
    await vote(page, slug, "bob", [a]);
    await vote(page, slug, "carol", [a]);

    const data = await detail(page, slug);
    expect(data.result.ballots).toBe(3);
    expect(data.result.options[0].votes).toBe(3);
    expect(data.result.options[0].percent).toBe(100);
  });
});

test.describe("Strawpoll Lite — ballots", () => {
  test("a single-choice poll rejects two answers", async ({ page }) => {
    const created = await createPoll(page, { multi: false });
    const ids = created.options.map((o) => o.id);

    const r = await vote(page, created.poll.slug, "greedy", ids);
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/single choice/i);
  });

  test("a multi-choice poll counts ballots and selections separately", async ({
    page,
  }) => {
    const created = await createPoll(page, { multi: true });
    const slug = created.poll.slug;
    const ids = created.options.map((o) => o.id);

    // three voters, each choosing all three options
    for (const voter of ["a", "b", "c"]) {
      const r = await vote(page, slug, voter, ids);
      expect(r.status()).toBe(201);
    }

    const data = await detail(page, slug);
    // 3 voters, 9 selections. Reporting "9 votes" would make the poll look three times
    // as popular as it is.
    expect(data.result.ballots).toBe(3);
    expect(data.result.total_votes).toBe(9);
    expect(data.result.options.every((o: { votes: number }) => o.votes === 3)).toBe(
      true
    );
  });

  test("voting for an option from another poll is refused", async ({ page }) => {
    const one = await createPoll(page);
    const two = await createPoll(page);

    const r = await vote(page, one.poll.slug, "sneaky", [two.options[0].id]);
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/not an option/i);
  });

  test("an empty ballot is refused", async ({ page }) => {
    const created = await createPoll(page);
    const r = await vote(page, created.poll.slug, "empty", []);
    expect(r.status()).toBe(400);
  });

  test("duplicate option ids in one ballot count once", async ({ page }) => {
    const created = await createPoll(page, { multi: true });
    const slug = created.poll.slug;
    const [a] = created.options.map((o) => o.id);

    await vote(page, slug, "double", [a, a, a]);

    const data = await detail(page, slug);
    expect(data.result.total_votes).toBe(1);
    expect(data.result.options[0].votes).toBe(1);
  });

  test("a closed poll refuses new votes but keeps its results", async ({ page }) => {
    const created = await createPoll(page);
    const slug = created.poll.slug;
    const [a] = created.options.map((o) => o.id);

    await vote(page, slug, "early", [a]);

    const closed = await page.request.patch("/api/polls", {
      data: { slug, closed: true },
    });
    expect(closed.status()).toBe(200);

    const late = await vote(page, slug, "late", [a]);
    expect(late.status()).toBe(400);
    expect((await late.json()).error).toMatch(/closed/i);

    const data = await detail(page, slug);
    expect(data.result.ballots).toBe(1);
    expect(data.result.options[0].votes).toBe(1);
  });
});

test.describe("Strawpoll Lite — poll management", () => {
  test("a poll needs at least two options", async ({ page }) => {
    const r = await page.request.post("/api/polls", {
      data: { question: "One option?", options: ["Only"] },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/at least two/i);
  });

  test("blank options are dropped, and the minimum still applies", async ({ page }) => {
    const r = await page.request.post("/api/polls", {
      data: { question: "Blanks?", options: ["A", "  ", ""] },
    });
    expect(r.status()).toBe(400);
  });

  test("a question is required", async ({ page }) => {
    const r = await page.request.post("/api/polls", {
      data: { question: "   ", options: ["A", "B"] },
    });
    expect(r.status()).toBe(400);
  });

  test("slugs are unique across polls", async ({ page }) => {
    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const created = await createPoll(page, { question: "Same question" });
      expect(seen.has(created.poll.slug)).toBe(false);
      seen.add(created.poll.slug);
    }
  });

  test("deleting a poll removes its votes", async ({ page }) => {
    const created = await createPoll(page);
    const slug = created.poll.slug;
    const [a] = created.options.map((o) => o.id);

    await vote(page, slug, "v1", [a]);

    const del = await page.request.delete(
      `/api/polls?slug=${encodeURIComponent(slug)}`
    );
    expect(del.status()).toBe(200);

    const gone = await page.request.get(`/api/polls?slug=${encodeURIComponent(slug)}`);
    expect(gone.status()).toBe(404);
  });

  test("listing without a slug returns the poll list", async ({ page }) => {
    await createPoll(page);
    // Number(null) === 0 would take the detail branch here
    const r = await page.request.get("/api/polls");
    expect(r.status()).toBe(200);
    const data = await r.json();
    expect(Array.isArray(data.polls)).toBe(true);
  });

  test("a missing poll is a 404", async ({ page }) => {
    const r = await page.request.get("/api/polls?slug=nosuchpoll");
    expect(r.status()).toBe(404);
  });
});

test.describe("Strawpoll Lite — UI", () => {
  test("votes through the UI and sees results", async ({ page }) => {
    const created = await createPoll(page, {
      question: "Which database?",
      options: ["SQLite", "Postgres"],
    });

    await page.goto(`/?poll=${created.poll.slug}`);
    const first = created.options[0].id;

    await expect(page.getByTestId(`option-${first}`)).toBeVisible({
      timeout: 20000,
    });
    await page.getByTestId(`option-${first}`).click();
    await page.getByTestId("submit-vote").click();

    await expect(page.getByTestId("already-voted")).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByTestId(`percent-${first}`)).toHaveText("100%");
    await expect(page.getByTestId("ballot-count")).toHaveText("1");
  });

  test("the no-results notice shows before any vote", async ({ page }) => {
    const created = await createPoll(page);
    await page.goto(`/?poll=${created.poll.slug}`);

    await expect(page.getByTestId("no-results")).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId("submit-vote")).toBeVisible();
  });

  test("a tie is shown as a tie", async ({ page }) => {
    const created = await createPoll(page, { options: ["X", "Y"] });
    const slug = created.poll.slug;
    const ids = created.options.map((o) => o.id);

    await vote(page, slug, "v1", [ids[0]]);
    await vote(page, slug, "v2", [ids[1]]);

    await page.goto(`/?poll=${slug}`);
    // claiming a winner on a tie is a lie the UI must not tell
    await expect(page.getByTestId("tie-notice")).toBeVisible({ timeout: 20000 });
  });

  test("captures screenshots", async ({ page }) => {
    const created = await createPoll(page, {
      question: "Which of these would you self-host first?",
      description:
        "We are prioritising the next batch of apps. Pick the one you would actually deploy.",
      options: [
        "A password manager",
        "A status page",
        "An invoicing tool",
        "A wiki for the team",
        "Something else (comment)",
      ],
      multi: false,
    });

    const slug = created.poll.slug;
    const ids = created.options.map((o) => o.id);

    // A distribution that makes the percentage arithmetic visible: 41 / 23 / 17 /
    // 12 / 7 out of 100 sums to exactly 100 because of largest-remainder.
    const distribution = [41, 23, 17, 12, 7];
    let voter = 0;
    for (let i = 0; i < ids.length; i++) {
      for (let n = 0; n < distribution[i]; n++) {
        await vote(page, slug, `v${voter++}`, [ids[i]]);
      }
    }

    // a second poll so the sidebar is not a single row
    const other = await createPoll(page, {
      question: "How often do you restart your dev server?",
      options: ["Never", "A few times a day", "Constantly"],
    });
    await vote(page, other.poll.slug, "w1", [other.options[1].id]);
    await vote(page, other.poll.slug, "w2", [other.options[1].id]);
    await vote(page, other.poll.slug, "w3", [other.options[2].id]);

    await page.goto(`/?poll=${slug}`);
    await expect(page.getByTestId("options")).toBeVisible({ timeout: 20000 });

    // vote so the results are visible, then take the shot
    await page.getByTestId(`option-${ids[0]}`).click();
    await page.getByTestId("submit-vote").click();
    await expect(page.getByTestId("already-voted")).toBeVisible({
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: the create form
    await page.getByTestId("create-toggle").click();
    await page.getByTestId("new-question").fill("Where should we deploy?");
    await page.getByTestId("new-option-0").fill("A single VPS");
    await page.getByTestId("new-option-1").fill("Managed platform");
    await page.getByTestId("add-option").click();
    await page.getByTestId("new-option-2").fill("On-premises");
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
