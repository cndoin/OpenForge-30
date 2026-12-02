import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Flashcards Lite.
 *
 * The SM-2 scheduler is the only real algorithm in this app, and its failure modes are
 * subtle rather than loud. So the tests pin the properties that make a scheduler
 * trustworthy:
 *
 *   - integer arithmetic, because a float ease factor accumulates error over thousands of
 *     reviews and a card's history stops being reproducible
 *   - the 1.30 ease floor, without which a badly graded card converges to zero and is
 *     never shown again
 *   - a lapse RESETS the interval rather than shrinking it, or the card re-enters the
 *     queue every two days forever
 *   - due dates are computed as calendar dates, not by adding milliseconds, so a
 *     daylight-saving boundary cannot make "tomorrow" yesterday
 *   - the next state is computed on the SERVER from the stored card, never accepted from
 *     the client
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface Card {
  id: number;
  front: string;
  back: string;
  ease: number;
  interval_days: number;
  repetitions: number;
  due_at: string;
  lapses: number;
  due: boolean;
}

interface DeckDetail {
  deck: { id: number; name: string; description: string };
  cards: Card[];
  queue: number[];
  stats: {
    total: number;
    due: number;
    new_cards: number;
    learning: number;
    mature: number;
    average_ease: number;
  };
}

async function purge(page: Page) {
  const data = await (await page.request.get("/api/decks")).json();
  for (const d of (data.decks ?? []) as { id: number }[]) {
    await page.request.delete(`/api/decks?kind=deck&id=${d.id}`);
  }
}

test.beforeEach(async ({ page }) => {
  await purge(page);
});

async function createDeck(page: Page, name = uniq("Deck")) {
  const r = await page.request.post("/api/decks", {
    data: { action: "deck", name },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).deck as { id: number; name: string };
}

async function addCard(
  page: Page,
  deckId: number,
  front = uniq("Q"),
  back = "A"
) {
  const r = await page.request.post("/api/decks", {
    data: { action: "card", deck_id: deckId, front, back },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).card as Card;
}

async function grade(page: Page, cardId: number, g: number) {
  return await page.request.post("/api/review", {
    data: { card_id: cardId, grade: g },
  });
}

async function detail(page: Page, id: number): Promise<DeckDetail> {
  return await (await page.request.get(`/api/decks?id=${id}`)).json();
}

test.describe("Flashcards — SM-2 scheduling", () => {
  test("a new card starts due with default ease", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    expect(card.ease).toBe(250);
    expect(card.interval_days).toBe(0);
    expect(card.repetitions).toBe(0);
    expect(card.lapses).toBe(0);
  });

  test("the first passing review schedules one day ahead", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    const r = await grade(page, card.id, 4);
    const d = await r.json();

    expect(d.outcome.interval_days).toBe(1);
    expect(d.outcome.repetitions).toBe(1);
    expect(d.outcome.lapsed).toBe(false);
  });

  test("the second passing review schedules six days ahead", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    await grade(page, card.id, 4);
    const second = await (await grade(page, card.id, 4)).json();

    // SM-2 uses a fixed 6 days here rather than multiplying: the first interval carries
    // no information about difficulty.
    expect(second.outcome.interval_days).toBe(6);
    expect(second.outcome.repetitions).toBe(2);
  });

  test("the third review multiplies by the ease", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    await grade(page, card.id, 4);
    const second = await (await grade(page, card.id, 4)).json();
    const easeAfterSecond = second.outcome.ease;
    const intervalAfterSecond = second.outcome.interval_days;

    const third = await (await grade(page, card.id, 4)).json();

    // interval * ease, in integer arithmetic
    const expected = Math.round((intervalAfterSecond * third.outcome.ease) / 100);
    expect(third.outcome.interval_days).toBeGreaterThanOrEqual(expected - 1);
    expect(third.outcome.interval_days).toBeGreaterThan(intervalAfterSecond);
    expect(easeAfterSecond).toBeGreaterThanOrEqual(130);
  });

  test("every value in a long review chain stays an integer", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    // A float ease factor drifts: 2.5 * 0.72 is not 1.8 in IEEE 754. Twenty reviews is
    // enough for the drift to become visible in the stored state.
    for (let i = 0; i < 20; i++) {
      const r = await grade(page, card.id, 4);
      expect(r.status()).toBe(200);
      const d = await r.json();

      expect(Number.isInteger(d.card.ease), `ease must be an integer, got ${d.card.ease}`).toBe(
        true
      );
      expect(
        Number.isInteger(d.card.interval_days),
        `interval must be an integer, got ${d.card.interval_days}`
      ).toBe(true);
      expect(Number.isInteger(d.card.repetitions)).toBe(true);
    }

    const final = await detail(page, deck.id);
    expect(Number.isInteger(final.cards[0].ease)).toBe(true);
  });

  test("a failing grade resets the interval to one day", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    // build up a long interval first
    await grade(page, card.id, 4);
    await grade(page, card.id, 4);
    const grown = await (await grade(page, card.id, 4)).json();
    expect(grown.outcome.interval_days).toBeGreaterThan(6);

    const failed = await (await grade(page, card.id, 0)).json();

    // Merely shrinking the interval leaves a card that returns in two days, is failed
    // again, and never leaves the queue.
    expect(failed.outcome.interval_days).toBe(1);
    expect(failed.outcome.repetitions).toBe(0);
    expect(failed.outcome.lapsed).toBe(true);
  });

  test("a lapse increments the lapse counter", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    await grade(page, card.id, 4);
    await grade(page, card.id, 0);
    const d = await detail(page, deck.id);
    expect(d.cards[0].lapses).toBe(1);

    await grade(page, card.id, 0);
    const again = await detail(page, deck.id);
    expect(again.cards[0].lapses).toBe(2);
  });

  test("ease never falls below 1.30", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    // grade 0 repeatedly: without a floor, ease converges toward zero and the card is
    // never scheduled again
    for (let i = 0; i < 30; i++) {
      const r = await grade(page, card.id, 0);
      expect(r.status()).toBe(200);
    }

    const d = await detail(page, deck.id);
    expect(d.cards[0].ease).toBe(130);
  });

  test("a failed card still has a one-day interval, not zero", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    for (let i = 0; i < 10; i++) await grade(page, card.id, 0);

    const d = await detail(page, deck.id);
    // an interval of zero would make the card due forever
    expect(d.cards[0].interval_days).toBe(1);
    expect(d.cards[0].due).toBe(false); // scheduled tomorrow, not now
  });

  test("ease rises on an easy grade and falls on a hard one", async ({ page }) => {
    const easyDeck = await createDeck(page);
    const easyCard = await addCard(page, easyDeck.id);
    await grade(page, easyCard.id, 5);
    const easy = await detail(page, easyDeck.id);

    const hardDeck = await createDeck(page);
    const hardCard = await addCard(page, hardDeck.id);
    await grade(page, hardCard.id, 3);
    const hard = await detail(page, hardDeck.id);

    expect(easy.cards[0].ease).toBeGreaterThan(250);
    expect(hard.cards[0].ease).toBeLessThan(250);
  });

  test("ease is capped so a card cannot become infinitely easy", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    for (let i = 0; i < 40; i++) await grade(page, card.id, 5);

    const d = await detail(page, deck.id);
    expect(d.cards[0].ease).toBeLessThanOrEqual(400);
  });

  test("the interval is capped at ten years", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    for (let i = 0; i < 40; i++) await grade(page, card.id, 5);

    const d = await detail(page, deck.id);
    // beyond a few years the schedule stops being meaningful
    expect(d.cards[0].interval_days).toBeLessThanOrEqual(3650);
  });
});

test.describe("Flashcards — due dates", () => {
  test("a one-day interval produces a date one day ahead", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    const r = await grade(page, card.id, 4);
    const d = await r.json();

    const due = new Date(d.outcome.due_at);
    const now = new Date();

    // This is DATE-based scheduling, not a 24-hour timer: the card is due on the next
    // calendar day, at midnight UTC. Reviewed at 21:40 UTC that instant is two hours away,
    // and it is still correct -- the assertion is that the DATE advanced by one, not that
    // a duration elapsed.
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const dueUtc = Date.UTC(
      due.getUTCFullYear(),
      due.getUTCMonth(),
      due.getUTCDate()
    );

    expect(dueUtc - todayUtc).toBe(86400000);
    expect(due.getTime()).toBeGreaterThan(now.getTime());
  });

  test("the due date is midnight UTC of a calendar date", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    const r = await grade(page, card.id, 4);
    const d = await r.json();

    const due = new Date(d.outcome.due_at);
    // built from a UTC date, so a daylight-saving transition cannot shift it
    expect(due.getUTCHours()).toBe(0);
    expect(due.getUTCMinutes()).toBe(0);
    expect(due.getUTCSeconds()).toBe(0);
  });

  test("a card graded today is not due again today", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    await grade(page, card.id, 4);

    const d = await detail(page, deck.id);
    expect(d.cards[0].due).toBe(false);
    // and it leaves the due queue
    expect(d.queue).not.toContain(card.id);
  });

  test("a new card is in the due queue", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    const d = await detail(page, deck.id);
    expect(d.cards[0].due).toBe(true);
    expect(d.queue).toContain(card.id);
  });
});

test.describe("Flashcards — the review log", () => {
  test("a review records both the before and after state", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    await grade(page, card.id, 4);

    const r = await page.request.delete(`/api/review?card_id=${card.id}`);
    const d = await r.json();

    expect(d.history.length).toBe(1);
    const entry = d.history[0];
    // so a schedule can be reconstructed and audited rather than taken on trust
    expect(entry.grade).toBe(4);
    expect(entry.ease_before).toBe(250);
    expect(entry.ease_after).toBe(255);
    expect(entry.interval_before).toBe(0);
    expect(entry.interval_after).toBe(1);
  });

  test("history accumulates newest first", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    await grade(page, card.id, 4);
    await grade(page, card.id, 5);
    await grade(page, card.id, 0);

    const d = await (await page.request.delete(`/api/review?card_id=${card.id}`)).json();
    expect(d.history.length).toBe(3);
    expect(d.history[0].grade).toBe(0); // newest
    expect(d.history[2].grade).toBe(4); // oldest
  });

  test("the preview endpoint reports what each button would do", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    const r = await page.request.get(`/api/review?card_id=${card.id}`);
    const d = await r.json();

    expect(d.previews.length).toBe(4);
    const grades = d.previews.map((p: { grade: number }) => p.grade);
    expect(grades).toEqual([0, 3, 4, 5]);

    // a failing grade schedules tomorrow, the passing ones later
    const again = d.previews.find((p: { grade: number }) => p.grade === 0);
    const good = d.previews.find((p: { grade: number }) => p.grade === 4);
    expect(again.interval_days).toBe(1);
    expect(good.interval_days).toBe(1);
  });

  test("previewing does not change the card", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    await page.request.get(`/api/review?card_id=${card.id}`);
    await page.request.get(`/api/review?card_id=${card.id}`);

    const d = await detail(page, deck.id);
    // a preview that wrote state would make the buttons lie
    expect(d.cards[0].repetitions).toBe(0);
    expect(d.cards[0].interval_days).toBe(0);
  });
});

test.describe("Flashcards — server authority", () => {
  test("a grade outside 0-5 is refused", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    for (const bad of [-1, 6, 2.5, 99]) {
      const r = await grade(page, card.id, bad);
      expect(r.status(), `grade ${bad}`).toBe(400);
    }
  });

  test("the client cannot dictate the next interval", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    const r = await page.request.post("/api/review", {
      data: {
        card_id: card.id,
        grade: 4,
        // A stale tab or a buggy client sending its own schedule must be ignored: the
        // state is computed from the STORED card, not from the request.
        interval_days: 9999,
        ease: 9999,
        due_at: "2099-01-01T00:00:00Z",
      },
    });
    expect(r.status()).toBe(200);

    const d = await detail(page, deck.id);
    expect(d.cards[0].interval_days).toBe(1);
    expect(d.cards[0].ease).toBe(255);
  });

  test("reviewing a missing card is a 404", async ({ page }) => {
    const r = await grade(page, 999999, 4);
    expect(r.status()).toBe(404);
  });

  test("reviewing without a card id is refused", async ({ page }) => {
    const r = await page.request.post("/api/review", { data: { grade: 4 } });
    expect(r.status()).toBe(400);
  });
});

test.describe("Flashcards — decks and cards", () => {
  test("a deck name is required", async ({ page }) => {
    const r = await page.request.post("/api/decks", {
      data: { action: "deck", name: "  " },
    });
    expect(r.status()).toBe(400);
  });

  test("a card front is required", async ({ page }) => {
    const deck = await createDeck(page);
    const r = await page.request.post("/api/decks", {
      data: { action: "card", deck_id: deck.id, front: "  ", back: "x" },
    });
    expect(r.status()).toBe(400);
  });

  test("cards can be imported in bulk", async ({ page }) => {
    const deck = await createDeck(page);
    const r = await page.request.post("/api/decks", {
      data: {
        action: "import",
        deck_id: deck.id,
        cards: [
          { front: "hola", back: "hello" },
          { front: "adios", back: "goodbye" },
          { front: "  ", back: "skipped" },
        ],
      },
    });
    expect(r.status()).toBe(201);
    expect((await r.json()).added).toBe(2);

    const d = await detail(page, deck.id);
    expect(d.cards.length).toBe(2);
  });

  test("an import of nothing is refused", async ({ page }) => {
    const deck = await createDeck(page);
    const r = await page.request.post("/api/decks", {
      data: { action: "import", deck_id: deck.id, cards: [{ front: "", back: "" }] },
    });
    expect(r.status()).toBe(400);
  });

  test("stats separate new, learning and mature cards", async ({ page }) => {
    const deck = await createDeck(page);
    const card = await addCard(page, deck.id);

    let d = await detail(page, deck.id);
    expect(d.stats.new_cards).toBe(1);
    expect(d.stats.learning).toBe(0);

    // drive it to a mature interval (>= 21 days)
    await grade(page, card.id, 5);
    await grade(page, card.id, 5);
    await grade(page, card.id, 5);
    await grade(page, card.id, 5);

    d = await detail(page, deck.id);
    expect(d.stats.mature).toBe(1);
    expect(d.stats.new_cards).toBe(0);
  });

  test("deleting a deck removes its cards", async ({ page }) => {
    const deck = await createDeck(page);
    await addCard(page, deck.id);

    const del = await page.request.delete(`/api/decks?kind=deck&id=${deck.id}`);
    expect(del.status()).toBe(200);

    const gone = await page.request.get(`/api/decks?id=${deck.id}`);
    expect(gone.status()).toBe(404);
  });

  test("listing without an id returns the list", async ({ page }) => {
    await createDeck(page);
    // Number(null) === 0 would take the detail branch
    const r = await page.request.get("/api/decks");
    expect(r.status()).toBe(200);
    const d = await r.json();
    expect(Array.isArray(d.decks)).toBe(true);
  });
});

test.describe("Flashcards — UI", () => {
  test("studying a card and grading it advances the queue", async ({ page }) => {
    const deck = await createDeck(page, uniq("Study"));
    await addCard(page, deck.id, "What is 2+2?", "4");
    // a second card, so grading the first ADVANCES the queue rather than ending the
    // session -- with one card the study pane closes and the outcome line goes with it
    await addCard(page, deck.id, "What is 3+3?", "6");

    await page.goto(`/?deck=${deck.id}`);
    await page.getByTestId("start-study").click();

    await expect(page.getByTestId("card-front")).toContainText("What is 2+2?", {
      timeout: 20000,
    });

    await page.getByTestId("reveal").click();
    await expect(page.getByTestId("card-back")).toContainText("4");

    await page.getByTestId("grade-4").click();
    await expect(page.getByTestId("last-outcome")).toContainText("next in 1 day", {
      timeout: 20000,
    });

    // the queue advanced to the second card
    await expect(page.getByTestId("card-front")).toContainText("What is 3+3?", {
      timeout: 20000,
    });
  });

  test("a graded card leaves the due queue", async ({ page }) => {
    const deck = await createDeck(page, uniq("Queue"));
    const card = await addCard(page, deck.id, "Q1", "A1");

    await page.goto(`/?deck=${deck.id}`);
    await expect(page.getByTestId("due-count")).toContainText("1 due", {
      timeout: 20000,
    });

    await page.getByTestId("start-study").click();
    await page.getByTestId("reveal").click();
    await page.getByTestId("grade-5").click();

    await expect(page.getByTestId("nothing-due")).toBeVisible({ timeout: 20000 });

    const d = await detail(page, deck.id);
    expect(d.queue).not.toContain(card.id);
  });

  test("the grade buttons show the interval they would apply", async ({ page }) => {
    const deck = await createDeck(page, uniq("Preview"));
    await addCard(page, deck.id, "Q", "A");

    await page.goto(`/?deck=${deck.id}`);
    await page.getByTestId("start-study").click();
    await page.getByTestId("reveal").click();

    // the label must be honest about what the click does
    await expect(page.getByTestId("grade-4")).toContainText("1 day", {
      timeout: 20000,
    });
  });

  test("captures screenshots", async ({ page }) => {
    const created = await page.request.post("/api/decks", {
      data: {
        action: "deck",
        name: "Spanish — core 500",
        description: "The most frequent words, with example sentences.",
      },
    });
    const deckId = (await created.json()).deck.id as number;

    const rows = [
      { front: "la casa", back: "the house" },
      { front: "el perro", back: "the dog" },
      { front: "aunque", back: "although / even though" },
      { front: "sin embargo", back: "however, nevertheless" },
      { front: "echar de menos", back: "to miss (someone)" },
      { front: "dar con", back: "to find, to come across" },
      { front: "ponerse de acuerdo", back: "to reach an agreement" },
      { front: "valer la pena", back: "to be worth it" },
    ];

    await page.request.post("/api/decks", {
      data: { action: "import", deck_id: deckId, cards: rows },
    });

    // give a few cards real history so the screenshot is not all "new"
    const d = await detail(page, deckId);
    const ids = d.cards.map((c) => c.id);
    for (const cardId of ids.slice(0, 4)) {
      await page.request.post("/api/review", {
        data: { card_id: cardId, grade: 5 },
      });
      await page.request.post("/api/review", {
        data: { card_id: cardId, grade: 4 },
      });
    }
    for (const cardId of ids.slice(4, 6)) {
      await page.request.post("/api/review", {
        data: { card_id: cardId, grade: 5 },
      });
    }

    await page.goto(`/?deck=${deckId}`);
    await expect(page.getByTestId("card-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: mid-review, which is the actual product
    await page.getByTestId("start-study").click();
    await page.getByTestId("reveal").click();
    await expect(page.getByTestId("grade-buttons")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
