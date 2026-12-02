import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Habitica Lite.
 *
 * A gamified tracker is easy to make *look* right and hard to make arithmetically
 * honest. The tests target the arithmetic:
 *
 *   - a check-in counts ONCE per day, including under concurrent taps
 *   - level is DERIVED from total XP, so it cannot drift
 *   - HP is clamped to [0, max]
 *   - a positive-only habit cannot be marked as a slip
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface HabitOptions {
  name?: string;
  kind?: string;
  difficulty?: string;
  positive_only?: boolean;
}

async function createHabit(page: Page, opts: HabitOptions = {}): Promise<number> {
  const r = await page.request.post("/api/habits", {
    data: {
      name: opts.name ?? uniq("Habit"),
      kind: opts.kind ?? "habit",
      difficulty: opts.difficulty ?? "easy",
      positive_only: opts.positive_only ?? false,
    },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).habit.id as number;
}

async function profileOf(page: Page): Promise<{
  xp: number;
  gold: number;
  hp: number;
  max_hp: number;
  level: number;
  intoLevel: number;
  needed: number;
}> {
  const data = await (await page.request.get("/api/habits")).json();
  return data.profile;
}

async function logAction(
  page: Page,
  habitId: number,
  direction: "up" | "down" = "up"
) {
  return await page.request.post("/api/log", {
    data: { habit_id: habitId, direction, offset_minutes: 0 },
  });
}

test.describe("Habitica Lite — once per day", () => {
  test("a check-in awards XP", async ({ page }) => {
    const before = await profileOf(page);
    const habit = await createHabit(page, { difficulty: "medium" });

    const r = await logAction(page, habit);
    expect(r.status()).toBe(201);

    const after = await profileOf(page);
    // medium is 10 XP, 5 gold
    expect(after.xp).toBe(before.xp + 10);
    expect(after.gold).toBe(before.gold + 5);
  });

  test("a second check-in on the same day is refused", async ({ page }) => {
    const habit = await createHabit(page, { difficulty: "trivial" });

    const first = await logAction(page, habit);
    expect(first.status()).toBe(201);

    const before = await profileOf(page);
    const second = await logAction(page, habit);
    // 409, not silent success
    expect(second.status()).toBe(409);

    const after = await profileOf(page);
    expect(after.xp).toBe(before.xp);
  });

  test("concurrent taps award XP once", async ({ page }) => {
    const before = await profileOf(page);
    const habit = await createHabit(page, { difficulty: "easy" });

    // Both pass a SELECT-then-INSERT check. The UNIQUE index on
    // (habit_id, day, direction) is what makes exactly one of them count.
    const results = await Promise.all([
      logAction(page, habit),
      logAction(page, habit),
      logAction(page, habit),
    ]);

    const ok = results.filter((r) => r.status() === 201);
    expect(ok.length).toBe(1);

    const after = await profileOf(page);
    // easy is 5 XP: exactly one award
    expect(after.xp).toBe(before.xp + 5);
  });

  test("a slip can be logged once too", async ({ page }) => {
    const habit = await createHabit(page, { difficulty: "easy" });

    const first = await logAction(page, habit, "down");
    expect(first.status()).toBe(201);

    const second = await logAction(page, habit, "down");
    expect(second.status()).toBe(409);
  });

  test("up and down on the same day are separate events", async ({ page }) => {
    const habit = await createHabit(page, { difficulty: "easy" });

    const up = await logAction(page, habit, "up");
    expect(up.status()).toBe(201);

    // a slip is a different direction, so it is not blocked by the up log
    const down = await logAction(page, habit, "down");
    expect(down.status()).toBe(201);
  });
});

test.describe("Habitica Lite — levels", () => {
  test("level is derived from total XP", async ({ page }) => {
    const p = await profileOf(page);
    // level 1 needs 0, level 2 needs 100, level 3 needs 250
    expect(p.level).toBeGreaterThanOrEqual(1);

    if (p.xp < 100) expect(p.level).toBe(1);
    else if (p.xp < 250) expect(p.level).toBe(2);
    else if (p.xp < 450) expect(p.level).toBe(3);
  });

  test("enough XP produces a level-up", async ({ page }) => {
    const before = await profileOf(page);
    const habit = await createHabit(page, { difficulty: "hard" });

    // hard is 20 XP. Log it across days by rewriting the day via separate habits:
    // six habits at 20 XP = 120 XP, enough to cross 100 if we are near it.
    const habits: number[] = [habit];
    for (let i = 0; i < 6; i++) {
      habits.push(await createHabit(page, { difficulty: "hard" }));
    }

    for (const h of habits) {
      await logAction(page, h);
    }

    const after = await profileOf(page);
    expect(after.xp).toBe(before.xp + habits.length * 20);

    // the level must agree with the XP total, whatever that is
    if (after.xp >= 100) expect(after.level).toBeGreaterThanOrEqual(2);
  });

  test("the progress bar figures are consistent", async ({ page }) => {
    const p = await profileOf(page);
    // intoLevel and needed must both be non-negative and intoLevel < needed
    expect(p.intoLevel).toBeGreaterThanOrEqual(0);
    expect(p.needed).toBeGreaterThan(0);
    expect(p.intoLevel).toBeLessThan(p.needed);
  });
});

test.describe("Habitica Lite — HP", () => {
  test("a slip on a habit costs HP", async ({ page }) => {
    const habit = await createHabit(page, { difficulty: "medium" });

    const before = await profileOf(page);
    const r = await logAction(page, habit, "down");
    expect(r.status()).toBe(201);

    const after = await profileOf(page);
    // medium penalty is 5
    expect(after.hp).toBe(Math.max(0, before.hp - 5));
  });

  test("a positive-only habit cannot be marked as a slip", async ({ page }) => {
    const habit = await createHabit(page, { positive_only: true });

    const r = await logAction(page, habit, "down");
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/positive-only/i);
  });

  test("HP never goes below zero", async ({ page }) => {
    // Twenty hard slips: 200 HP of damage against a maximum of 50.
    const habits: number[] = [];
    for (let i = 0; i < 20; i++) {
      habits.push(await createHabit(page, { difficulty: "hard" }));
    }
    for (const h of habits) {
      await logAction(page, h, "down");
    }

    const after = await profileOf(page);
    expect(after.hp).toBeGreaterThanOrEqual(0);
    expect(after.hp).toBeLessThanOrEqual(after.max_hp);
  });

  test("HP never exceeds the maximum", async ({ page }) => {
    const p = await profileOf(page);
    expect(p.hp).toBeLessThanOrEqual(p.max_hp);
  });
});

test.describe("Habitica Lite — validation", () => {
  test("a habit with no name is refused", async ({ page }) => {
    const r = await page.request.post("/api/habits", { data: { name: "  " } });
    expect(r.status()).toBe(400);
  });

  test("an unknown difficulty is refused on update", async ({ page }) => {
    const habit = await createHabit(page);
    const r = await page.request.patch("/api/habits", {
      data: { id: habit, difficulty: "impossible" },
    });
    expect(r.status()).toBe(400);
  });

  test("logging against a missing habit is a 404", async ({ page }) => {
    const r = await page.request.post("/api/log", {
      data: { habit_id: 999999, direction: "up" },
    });
    expect(r.status()).toBe(404);
  });

  test("deleting a habit keeps the XP already earned", async ({ page }) => {
    const habit = await createHabit(page, { difficulty: "hard" });
    const before = await profileOf(page);

    await logAction(page, habit);
    const afterLog = await profileOf(page);
    expect(afterLog.xp).toBe(before.xp + 20);

    const del = await page.request.delete(`/api/habits?id=${habit}`);
    expect(del.status()).toBe(200);

    const afterDelete = await profileOf(page);
    // the XP was earned; removing it retroactively would let somebody reset a level
    expect(afterDelete.xp).toBe(afterLog.xp);
  });
});

test.describe("Habitica Lite — UI", () => {
  test("creating a habit and checking in through the UI", async ({ page }) => {
    const name = uniq("Read");

    await page.goto("/");
    await page.getByTestId("new-habit-toggle").click();
    await page.getByTestId("habit-name").fill(name);
    await page.getByTestId("habit-difficulty").selectOption("medium");
    await page.getByTestId("create-habit").click();

    await expect(page.getByTestId("habit-list")).toContainText(name, {
      timeout: 20000,
    });

    const data = await (await page.request.get("/api/habits")).json();
    const habit = data.habits.find((h: { name: string }) => h.name === name);
    const beforeHp = (await profileOf(page)).hp;

    await page.getByTestId(`up-${habit.id}`).click();
    await expect(page.getByTestId("notice-banner")).toContainText("+10 XP", {
      timeout: 20000,
    });

    // a second tap on the same day is refused, and says so without alarming
    await page.getByTestId(`up-${habit.id}`).click();
    await expect(page.getByTestId("notice-banner")).toContainText(
      "Already checked in",
      { timeout: 20000 }
    );

    // HP must not have moved from a positive action
    expect((await profileOf(page)).hp).toBe(beforeHp);
  });

  test("the XP bar reflects progress", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("xp-bar")).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId("level")).toContainText("Level");
  });

  test("a slip through the UI costs HP", async ({ page }) => {
    const habit = await createHabit(page, { difficulty: "medium" });

    await page.goto("/");
    await expect(page.getByTestId(`habit-${habit}`)).toBeVisible({
      timeout: 20000,
    });

    const before = await profileOf(page);
    await page.getByTestId(`down-${habit}`).click();
    await expect(page.getByTestId("notice-banner")).toContainText("-5 HP", {
      timeout: 20000,
    });

    const after = await profileOf(page);
    expect(after.hp).toBe(Math.max(0, before.hp - 5));
  });

  test("captures screenshots", async ({ page }) => {
    // purge habits so the screenshot documents the app, not the test run
    const existing = await (await page.request.get("/api/habits")).json();
    for (const h of existing.habits as { id: number }[]) {
      await page.request.delete(`/api/habits?id=${h.id}`);
    }

    const specs = [
      { name: "Morning run", kind: "daily", difficulty: "hard", positive_only: true },
      { name: "Read 20 pages", kind: "daily", difficulty: "medium", positive_only: true },
      { name: "No sugar", kind: "habit", difficulty: "medium", positive_only: false },
      { name: "Inbox zero", kind: "daily", difficulty: "easy", positive_only: true },
      { name: "Call a friend", kind: "habit", difficulty: "easy", positive_only: true },
      { name: "Finish the proposal", kind: "todo", difficulty: "hard", positive_only: true },
    ];

    const ids: number[] = [];
    for (const s of specs) {
      const r = await page.request.post("/api/habits", { data: s });
      ids.push((await r.json()).habit.id as number);
    }

    // A mix of check-ins and slips so the counters and HP are not empty. Each habit
    // can only be logged once per day, which is why there are several.
    for (const id of ids.slice(0, 4)) {
      await page.request.post("/api/log", {
        data: { habit_id: id, direction: "up", offset_minutes: 0 },
      });
    }

    await page.goto("/");
    await expect(page.getByTestId("habit-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId("new-habit-toggle").click();
    await page.getByTestId("habit-name").fill("Meditate");
    await page.getByTestId("habit-difficulty").selectOption("medium");
    await expect(page.getByTestId("habit-name")).toHaveValue("Meditate");
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
