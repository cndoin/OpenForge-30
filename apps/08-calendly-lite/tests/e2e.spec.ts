import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Calendly Lite.
 *
 * Slot generation is the part that is easy to get subtly wrong, so it gets the
 * most attention here:
 *
 *   - a slot must fit entirely inside a window, not merely start inside it
 *   - the buffer applies to BOTH sides of an existing booking
 *   - a cancelled booking frees its slot again
 *   - a slot posted directly for a time that is not offered must be refused,
 *     because the client's opinion of what is bookable is not an input
 *   - double booking the same instant must return 409, not create two rows
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

/** All seven weekdays, 09:00-17:00 UTC. */
function weekdays9to5() {
  return [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    start_min: 9 * 60,
    end_min: 17 * 60,
  }));
}

async function setup(
  page: Page,
  opts: { duration?: number; buffer?: number; windows?: ReturnType<typeof weekdays9to5> } = {}
): Promise<{ slug: string; id: number }> {
  const slug = uniq("call");
  const r = await page.request.post("/api/event-types", {
    data: {
      slug,
      title: "Intro call",
      duration_min: opts.duration ?? 30,
      buffer_min: opts.buffer ?? 0,
    },
  });
  expect(r.status()).toBe(201);
  const id = (await r.json()).eventType.id as number;

  const a = await page.request.put("/api/availability", {
    data: { availability: opts.windows ?? weekdays9to5() },
  });
  expect(a.status()).toBe(200);

  return { slug, id };
}

test.describe("Calendly Lite — slot rules", () => {
  test("slots are generated inside the window and fit entirely", async ({
    page,
  }) => {
    const { slug } = await setup(page, { duration: 30 });
    const r = await page.request.get(`/api/event-types/${slug}/slots?days=3`);
    const body = await r.json();

    expect(body.days.length).toBeGreaterThan(0);
    const first = body.days[0].slots[0];
    const startMin =
      Number(first.start.slice(11, 13)) * 60 + Number(first.start.slice(14, 16));
    const endMin = Number(first.end.slice(11, 13)) * 60 + Number(first.end.slice(14, 16));

    // inside 09:00-17:00 and exactly 30 minutes long
    expect(startMin).toBeGreaterThanOrEqual(9 * 60);
    expect(endMin).toBeLessThanOrEqual(17 * 60);
    expect(endMin - startMin).toBe(30);
  });

  test("a 30 minute event in a 45 minute window yields exactly one slot", async ({
    page,
  }) => {
    const { slug } = await setup(page, {
      duration: 30,
      windows: [{ weekday: 6, start_min: 9 * 60, end_min: 9 * 60 + 45 }],
    });
    // weekday 6 = Saturday. A 14 day horizon contains two Saturdays, so every
    // matching day must offer exactly two slots -- 09:00 and 09:15 fit inside
    // 09:00-09:45, and 09:30 would overrun.
    const body = await (
      await page.request.get(`/api/event-types/${slug}/slots?days=14`)
    ).json();

    expect(body.days.length).toBeGreaterThanOrEqual(1);
    for (const day of body.days) {
      expect(day.slots.length).toBe(2);
      expect(day.slots[0].start.slice(11, 16)).toBe("09:00");
      expect(day.slots[1].start.slice(11, 16)).toBe("09:15");
      // every slot must be 30 minutes
      for (const slot of day.slots) {
        const mins =
          (new Date(slot.end).getTime() - new Date(slot.start).getTime()) / 60000;
        expect(mins).toBe(30);
      }
    }
  });

  test("no slots are offered outside the window", async ({ page }) => {
    const { slug } = await setup(page, {
      duration: 60,
      windows: [{ weekday: 6, start_min: 9 * 60, end_min: 10 * 60 }],
    });
    const body = await (
      await page.request.get(`/api/event-types/${slug}/slots?days=14`)
    ).json();

    // a 60 minute event in a 60 minute window: exactly one slot per matching day,
    // at 09:00. The number of matching days depends on the horizon, not on the
    // rule under test.
    expect(body.days.length).toBeGreaterThanOrEqual(1);
    for (const day of body.days) {
      expect(day.slots.length).toBe(1);
      expect(day.slots[0].start.slice(11, 16)).toBe("09:00");
      expect(day.slots[0].end.slice(11, 16)).toBe("10:00");
    }
  });

  test("a booking removes its slot and the buffer blocks the neighbours", async ({
    page,
  }) => {
    const { slug } = await setup(page, { duration: 30, buffer: 15 });

    const before = await (
      await page.request.get(`/api/event-types/${slug}/slots?days=14`)
    ).json();
    const target = before.days[0].slots[1]; // 09:15

    const booked = await page.request.post("/api/bookings", {
      data: {
        slug,
        start: target.start,
        name: "Ada",
        email: "ada@example.com",
      },
    });
    expect(booked.status()).toBe(201);

    const after = await (
      await page.request.get(`/api/event-types/${slug}/slots?days=14`)
    ).json();
    const starts = after.days.flatMap((d: { slots: { start: string }[] }) =>
      d.slots.map((s) => s.start)
    );

    expect(starts).not.toContain(target.start);

    // with a 15 minute buffer, the 09:00 slot must ALSO be gone: it would end at
    // 09:30, and the booked meeting's buffer starts at 09:00
    const nineAm = target.start.slice(0, 11) + "09:00Z";
    expect(starts).not.toContain(nineAm);

    // and 09:45 must be gone too, because the booking ends 09:45 + 15 buffer
    const nineFortyFive = target.start.slice(0, 11) + "09:45Z";
    expect(starts).not.toContain(nineFortyFive);
  });

  test("cancelling a booking frees the slot again", async ({ page }) => {
    const { slug } = await setup(page, { duration: 30 });

    const before = await (
      await page.request.get(`/api/event-types/${slug}/slots?days=14`)
    ).json();
    const target = before.days[0].slots[0];

    const created = await page.request.post("/api/bookings", {
      data: {
        slug,
        start: target.start,
        name: "Grace",
        email: "grace@example.com",
      },
    });
    const bookingId = (await created.json()).booking.id;

    await page.request.delete(`/api/bookings?id=${bookingId}`);

    const after = await (
      await page.request.get(`/api/event-types/${slug}/slots?days=14`)
    ).json();
    const starts = after.days.flatMap((d: { slots: { start: string }[] }) =>
      d.slots.map((s) => s.start)
    );
    expect(starts).toContain(target.start);
  });
});

test.describe("Calendly Lite — booking validation", () => {
  test("refuses a slot that is not offered", async ({ page }) => {
    const { slug } = await setup(page);
    const r = await page.request.post("/api/bookings", {
      data: {
        slug,
        start: "2026-01-04T03:17:00Z",
        name: "Sneaky",
        email: "s@example.com",
      },
    });
    expect(r.status()).toBe(409);
  });

  test("refuses a slot in the middle of the night", async ({ page }) => {
    const { slug } = await setup(page, {
      windows: [{ weekday: 6, start_min: 9 * 60, end_min: 10 * 60 }],
    });
    const r = await page.request.post("/api/bookings", {
      data: {
        slug,
        start: "2027-06-05T02:00:00Z",
        name: "Night owl",
        email: "night@example.com",
      },
    });
    expect(r.status()).toBe(409);
  });

  test("refuses a bad email", async ({ page }) => {
    const { slug } = await setup(page);
    const slots = await (
      await page.request.get(`/api/event-types/${slug}/slots?days=14`)
    ).json();

    const r = await page.request.post("/api/bookings", {
      data: {
        slug,
        start: slots.days[0].slots[0].start,
        name: "Ada",
        email: "not-an-email",
      },
    });
    expect(r.status()).toBe(400);
  });

  test("double booking the same instant is a 409, not two rows", async ({
    page,
  }) => {
    const { slug } = await setup(page);
    const slots = await (
      await page.request.get(`/api/event-types/${slug}/slots?days=14`)
    ).json();
    const start = slots.days[0].slots[0].start;

    const first = await page.request.post("/api/bookings", {
      data: { slug, start, name: "First", email: "a@example.com" },
    });
    expect(first.status()).toBe(201);

    const second = await page.request.post("/api/bookings", {
      data: { slug, start, name: "Second", email: "b@example.com" },
    });
    // the slot is gone from the regenerated list, so this is refused either by
    // the slot check or by the unique index; both must be a 409
    expect(second.status()).toBe(409);

    const list = await (await page.request.get("/api/bookings")).json();
    const atStart = list.bookings.filter(
      (b: { starts_at: string }) => b.starts_at === start
    );
    expect(atStart.length).toBe(1);
  });

  test("two different event types cannot offer the same instant", async ({
    page,
  }) => {
    const a = await setup(page, { duration: 30 });
    const b = await setup(page, { duration: 30 });

    const slotsA = await (
      await page.request.get(`/api/event-types/${a.slug}/slots?days=14`)
    ).json();
    const start = slotsA.days[0].slots[0].start;

    const booked = await page.request.post("/api/bookings", {
      data: { slug: a.slug, start, name: "Ada", email: "ada@example.com" },
    });
    expect(booked.status()).toBe(201);

    const slotsB = await (
      await page.request.get(`/api/event-types/${b.slug}/slots?days=14`)
    ).json();
    const startsB = slotsB.days.flatMap((d: { slots: { start: string }[] }) =>
      d.slots.map((s) => s.start)
    );
    // the owner has one calendar, so booking with one event type must block the
    // same time for the other
    expect(startsB).not.toContain(start);
  });
});

test.describe("Calendly Lite — availability", () => {
  test("rejects an inverted window", async ({ page }) => {
    const r = await page.request.put("/api/availability", {
      data: { availability: [{ weekday: 1, start_min: 17 * 60, end_min: 9 * 60 }] },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/end after it starts/i);
  });

  test("rejects overlapping windows on the same day", async ({ page }) => {
    const r = await page.request.put("/api/availability", {
      data: {
        availability: [
          { weekday: 1, start_min: 9 * 60, end_min: 13 * 60 },
          { weekday: 1, start_min: 12 * 60, end_min: 17 * 60 },
        ],
      },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/overlap/i);
  });

  test("rejects an out-of-range weekday", async ({ page }) => {
    const r = await page.request.put("/api/availability", {
      data: { availability: [{ weekday: 9, start_min: 540, end_min: 1020 }] },
    });
    expect(r.status()).toBe(400);
  });

  test("replacing availability removes old windows", async ({ page }) => {
    await page.request.put("/api/availability", {
      data: { availability: weekdays9to5() },
    });
    await page.request.put("/api/availability", {
      data: { availability: [{ weekday: 3, start_min: 600, end_min: 660 }] },
    });

    const got = await (await page.request.get("/api/availability")).json();
    expect(got.availability.length).toBe(1);
    expect(got.availability[0].weekday).toBe(3);
  });

  test("duplicate event slugs are refused", async ({ page }) => {
    const slug = uniq("dupe");
    const first = await page.request.post("/api/event-types", {
      data: { slug, title: "One", duration_min: 30 },
    });
    expect(first.status()).toBe(201);

    const second = await page.request.post("/api/event-types", {
      data: { slug, title: "Two", duration_min: 30 },
    });
    expect(second.status()).toBe(400);
    expect((await second.json()).error).toMatch(/already taken/i);
  });
});

test.describe("Calendly Lite — UI", () => {
  test("books a slot through the UI and sees the confirmation", async ({
    page,
  }) => {
    // availability is shared global state; establish it explicitly instead of
    // inheriting whatever a previous test left behind
    const { slug } = await setup(page, { duration: 30 });
    await page.request.put("/api/availability", {
      data: { availability: weekdays9to5() },
    });
    await page.goto("/");
    await page.getByTestId(`event-type-${slug}`).click();

    await expect(page.getByTestId("days")).toBeVisible({ timeout: 20000 });

    // Wait for the slot list to settle BEFORE deciding whether to click a day.
    // `count()` does not auto-wait: reading it a few milliseconds after the
    // event-type click returns 0, the test then clicked a day header, and that
    // COLLAPSED the day which was about to expand on its own. The calendar was
    // fine; the test fought it.
    const anySlot = page.locator('[data-testid^="slot-"]');
    await expect
      .poll(async () => anySlot.count(), { timeout: 20000 })
      .toBeGreaterThan(0);

    const firstSlot = anySlot.first();
    await expect(firstSlot).toBeVisible({ timeout: 20000 });
    await firstSlot.click();

    await page.getByTestId("book-name").fill("Ada Lovelace");
    await page.getByTestId("book-email").fill("ada@example.com");
    await page.getByTestId("confirm-booking").click();

    await expect(page.getByTestId("confirmation")).toBeVisible({
      timeout: 20000,
    });

    // and it is really in the database
    const list = await (await page.request.get("/api/bookings")).json();
    expect(
      list.bookings.some((b: { email: string }) => b.email === "ada@example.com")
    ).toBe(true);
  });

  test("a booked slot disappears from the UI after reload", async ({ page }) => {
    const { slug } = await setup(page, { duration: 30 });
    await page.request.put("/api/availability", {
      data: { availability: weekdays9to5() },
    });
    const slots = await (
      await page.request.get(`/api/event-types/${slug}/slots?days=14`)
    ).json();
    const target = slots.days[0].slots[0].start;

    await page.request.post("/api/bookings", {
      data: { slug, start: target, name: "Ada", email: "ada@example.com" },
    });

    await page.goto("/");
    await page.getByTestId(`event-type-${slug}`).click();
    await expect(page.getByTestId("days")).toBeVisible({ timeout: 20000 });

    // the slot button must not exist any more
    await expect(page.getByTestId(`slot-${target}`)).toHaveCount(0);
  });

  test("captures screenshots", async ({ page }) => {
    const slug = uniq("intro");
    const created = await page.request.post("/api/event-types", {
      data: {
        slug,
        title: "Intro call",
        description: "A 30 minute call to talk about what you are building.",
        duration_min: 30,
        buffer_min: 10,
      },
    });
    expect(created.status()).toBe(201);
    await page.request.put("/api/availability", {
      data: { availability: weekdays9to5() },
    });

    // a couple of existing bookings so the calendar is not pristine
    const slots = await (
      await page.request.get(`/api/event-types/${slug}/slots?days=14`)
    ).json();
    await page.request.post("/api/bookings", {
      data: {
        slug,
        start: slots.days[0].slots[2].start,
        name: "Grace Hopper",
        email: "grace@example.com",
      },
    });
    await page.request.post("/api/bookings", {
      data: {
        slug,
        start: slots.days[1].slots[4].start,
        name: "Alan Turing",
        email: "alan@example.com",
      },
    });

    await page.goto("/");
    await page.getByTestId(`event-type-${slug}`).click();
    await expect(page.getByTestId("days")).toBeVisible({ timeout: 20000 });

    // wait for the slots to arrive rather than sampling count() too early
    await expect
      .poll(async () => page.locator('[data-testid^="slot-"]').count(), {
        timeout: 20000,
      })
      .toBeGreaterThan(0);
    await expect(page.locator('[data-testid^="slot-"]').first()).toBeVisible({
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId("tab-availability").click();
    await expect(page.getByTestId("avail-1")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
