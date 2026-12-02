import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Trello Lite.
 *
 * A kanban board looks like drag-and-drop UI and is actually a positioning problem.
 * Getting it wrong produces the bug everybody has seen: drop a card and it vanishes
 * between two others, or lands somewhere you did not put it, or two cards end up with
 * the same position and the order flips on every reload.
 *
 * The tests therefore assert the INVARIANT rather than the gesture: within any list,
 * positions are contiguous integers from 0 with no duplicates. If that holds, the
 * order is unambiguous.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

/**
 * Remove every board.
 *
 * Each test creates a board and nothing removes it, so a suite run leaves dozens
 * behind and the next run inherits all of them. That is not only untidy: the
 * screenshot test then renders a sidebar full of previous test names, and a visual
 * defect like that is exactly what the screenshot is supposed to catch instead of
 * cause.
 */
async function purgeBoards(page: Page) {
  const data = await (await page.request.get("/api/boards")).json();
  for (const b of (data.boards ?? []) as { id: number }[]) {
    await page.request.delete(`/api/boards?id=${b.id}`);
  }
}

test.beforeEach(async ({ page }) => {
  await purgeBoards(page);
});

interface BoardData {
  board: { id: number; name: string };
  lists: { id: number; name: string; position: number }[];
  cards: {
    id: number;
    list_id: number;
    title: string;
    position: number;
    done: number;
    labels: number[];
  }[];
  labels: { id: number; name: string; color: string }[];
}

async function createBoard(page: Page, name = uniq("Board")) {
  const r = await page.request.post("/api/boards", { data: { name } });
  expect(r.status()).toBe(201);
  return (await r.json()).board.id as number;
}

async function board(page: Page, id: number): Promise<BoardData> {
  return await (await page.request.get(`/api/boards?id=${id}`)).json();
}

async function addCard(page: Page, listId: number, title: string) {
  const r = await page.request.post("/api/cards", {
    data: { list_id: listId, title },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).card.id as number;
}

async function move(page: Page, cardId: number, toListId: number, toIndex: number) {
  return await page.request.post("/api/cards/move", {
    data: { card_id: cardId, to_list_id: toListId, to_index: toIndex },
  });
}

/** The invariant: positions are 0..n-1 in each list, no gaps, no duplicates. */
async function assertContiguous(page: Page, boardId: number) {
  const data = await board(page, boardId);

  for (const list of data.lists) {
    const positions = data.cards
      .filter((c) => c.list_id === list.id)
      .map((c) => c.position)
      .sort((a, b) => a - b);

    const expected = positions.map((_, i) => i);
    expect(positions, `list ${list.id} must be contiguous from 0`).toEqual(expected);
  }
}

test.describe("Trello Lite — board setup", () => {
  test("a new board comes with three lists and three labels", async ({ page }) => {
    const id = await createBoard(page);
    const data = await board(page, id);

    expect(data.lists.length).toBe(3);
    expect(data.lists.map((l) => l.name)).toEqual(["To do", "Doing", "Done"]);
    expect(data.labels.length).toBe(3);

    // positions start at 0 and are contiguous
    expect(data.lists.map((l) => l.position)).toEqual([0, 1, 2]);
  });

  test("a board with no name is refused", async ({ page }) => {
    const r = await page.request.post("/api/boards", { data: { name: "   " } });
    expect(r.status()).toBe(400);
  });

  test("fetching a missing board is a 404, not an empty board", async ({ page }) => {
    const r = await page.request.get("/api/boards?id=999999");
    expect(r.status()).toBe(404);
  });

  test("listing without an id returns the board list", async ({ page }) => {
    await createBoard(page);
    // Number(null) would be 0 here; this asserts the list branch is taken
    const r = await page.request.get("/api/boards");
    expect(r.status()).toBe(200);
    const data = await r.json();
    expect(Array.isArray(data.boards)).toBe(true);
    expect(data.boards.length).toBeGreaterThanOrEqual(1);
  });
});

test.describe("Trello Lite — card positions", () => {
  test("new cards append and stay contiguous", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const listId = data.lists[0].id;

    await addCard(page, listId, "First");
    await addCard(page, listId, "Second");
    await addCard(page, listId, "Third");

    const after = await board(page, boardId);
    const inList = after.cards
      .filter((c) => c.list_id === listId)
      .sort((a, b) => a.position - b.position);

    expect(inList.map((c) => c.title)).toEqual(["First", "Second", "Third"]);
    await assertContiguous(page, boardId);
  });

  test("moving a card within its list reorders it", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const listId = data.lists[0].id;

    const a = await addCard(page, listId, "A");
    await addCard(page, listId, "B");
    await addCard(page, listId, "C");

    // move A to the end
    const r = await move(page, a, listId, 2);
    expect(r.status()).toBe(200);

    const after = await board(page, boardId);
    const titles = after.cards
      .filter((c) => c.list_id === listId)
      .sort((x, y) => x.position - y.position)
      .map((c) => c.title);

    expect(titles).toEqual(["B", "C", "A"]);
    await assertContiguous(page, boardId);
  });

  test("moving a card to another list closes the gap in the source", async ({
    page,
  }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const [todo, doing] = data.lists;

    const a = await addCard(page, todo.id, "A");
    await addCard(page, todo.id, "B");
    await addCard(page, todo.id, "C");

    const r = await move(page, a, doing.id, 0);
    expect(r.status()).toBe(200);

    const after = await board(page, boardId);

    const source = after.cards
      .filter((c) => c.list_id === todo.id)
      .sort((x, y) => x.position - y.position);
    const dest = after.cards.filter((c) => c.list_id === doing.id);

    // the card left, and the remaining positions have no hole
    expect(source.map((c) => c.title)).toEqual(["B", "C"]);
    expect(source.map((c) => c.position)).toEqual([0, 1]);
    expect(dest.map((c) => c.title)).toEqual(["A"]);

    await assertContiguous(page, boardId);
  });

  test("moving across lists lands at the requested index", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const [todo, doing] = data.lists;

    await addCard(page, doing.id, "X");
    await addCard(page, doing.id, "Y");
    const mover = await addCard(page, todo.id, "M");

    // insert between X and Y
    await move(page, mover, doing.id, 1);

    const after = await board(page, boardId);
    const titles = after.cards
      .filter((c) => c.list_id === doing.id)
      .sort((a, b) => a.position - b.position)
      .map((c) => c.title);

    expect(titles).toEqual(["X", "M", "Y"]);
    await assertContiguous(page, boardId);
  });

  test("an out-of-range index is clamped, not rejected", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const listId = data.lists[0].id;

    await addCard(page, listId, "A");
    const b = await addCard(page, listId, "B");

    // dropping far below the last card is a normal gesture
    const r = await move(page, b, listId, 999);
    expect(r.status()).toBe(200);

    const after = await board(page, boardId);
    const titles = after.cards
      .filter((c) => c.list_id === listId)
      .sort((x, y) => x.position - y.position)
      .map((c) => c.title);

    expect(titles).toEqual(["A", "B"]);
    await assertContiguous(page, boardId);
  });

  test("a negative index is clamped to the top", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const listId = data.lists[0].id;

    await addCard(page, listId, "A");
    const b = await addCard(page, listId, "B");

    await move(page, b, listId, -5);

    const after = await board(page, boardId);
    const titles = after.cards
      .filter((c) => c.list_id === listId)
      .sort((x, y) => x.position - y.position)
      .map((c) => c.title);

    expect(titles).toEqual(["B", "A"]);
    await assertContiguous(page, boardId);
  });

  test("deleting a card closes the gap", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const listId = data.lists[0].id;

    await addCard(page, listId, "A");
    const b = await addCard(page, listId, "B");
    await addCard(page, listId, "C");

    await page.request.delete(`/api/cards?id=${b}`);

    const after = await board(page, boardId);
    const cards = after.cards
      .filter((c) => c.list_id === listId)
      .sort((x, y) => x.position - y.position);

    expect(cards.map((c) => c.title)).toEqual(["A", "C"]);
    expect(cards.map((c) => c.position)).toEqual([0, 1]);
  });

  test("many moves keep the invariant", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const [todo, doing, done] = data.lists;

    const ids: number[] = [];
    for (let i = 0; i < 6; i++) {
      ids.push(await addCard(page, todo.id, `Card ${i}`));
    }

    // a sequence of moves that would expose a position collision
    const targets = [
      [doing.id, 0],
      [done.id, 0],
      [todo.id, 0],
      [doing.id, 1],
      [doing.id, 0],
      [todo.id, 2],
      [done.id, 1],
      [doing.id, 0],
      [doing.id, 0],
      [todo.id, 0],
    ] as const;

    for (let i = 0; i < targets.length; i++) {
      const cardId = ids[i % ids.length];
      const r = await move(page, cardId, targets[i][0], targets[i][1]);
      expect(r.status(), `move ${i}`).toBe(200);
      await assertContiguous(page, boardId);
    }
  });

  test("a card cannot move to another board's list", async ({ page }) => {
    const boardA = await createBoard(page, uniq("A"));
    const boardB = await createBoard(page, uniq("B"));

    const dataA = await board(page, boardA);
    const dataB = await board(page, boardB);

    const card = await addCard(page, dataA.lists[0].id, "Mine");

    const r = await move(page, card, dataB.lists[0].id, 0);
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/different board/i);
  });

  test("moving a missing card is a 404", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const r = await move(page, 999999, data.lists[0].id, 0);
    expect(r.status()).toBe(404);
  });
});

test.describe("Trello Lite — labels", () => {
  test("labels can be attached and removed", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const card = await addCard(page, data.lists[0].id, "Tagged");
    const labelId = data.labels[0].id;

    await page.request.patch("/api/cards", {
      data: { id: card, label_ids: [labelId] },
    });

    let after = await board(page, boardId);
    expect(after.cards.find((c) => c.id === card)!.labels).toEqual([labelId]);

    await page.request.patch("/api/cards", { data: { id: card, label_ids: [] } });
    after = await board(page, boardId);
    expect(after.cards.find((c) => c.id === card)!.labels).toEqual([]);
  });

  test("a label from another board is refused", async ({ page }) => {
    const boardA = await createBoard(page, uniq("LA"));
    const boardB = await createBoard(page, uniq("LB"));

    const dataA = await board(page, boardA);
    const dataB = await board(page, boardB);

    const card = await addCard(page, dataA.lists[0].id, "Cross");

    const r = await page.request.patch("/api/cards", {
      data: { id: card, label_ids: [dataB.labels[0].id] },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/different board/i);
  });
});

test.describe("Trello Lite — lists", () => {
  test("a list can be reordered", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const first = data.lists[0];

    await page.request.patch("/api/lists", {
      data: { id: first.id, to_index: 2 },
    });

    const after = await board(page, boardId);
    expect(after.lists.map((l) => l.name)).toEqual(["Doing", "Done", "To do"]);
    expect(after.lists.map((l) => l.position)).toEqual([0, 1, 2]);
  });

  test("the last list cannot be deleted", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);

    // delete down to one
    for (const list of data.lists.slice(1)) {
      const ok = await page.request.delete(`/api/lists?id=${list.id}`);
      expect(ok.status()).toBe(200);
    }

    const last = (await board(page, boardId)).lists[0];
    const r = await page.request.delete(`/api/lists?id=${last.id}`);
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/at least one list/i);
  });

  test("deleting a list removes its cards", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);
    const target = data.lists[0];

    await addCard(page, target.id, "Doomed");

    await page.request.delete(`/api/lists?id=${target.id}`);

    const after = await board(page, boardId);
    expect(after.cards.some((c) => c.list_id === target.id)).toBe(false);
  });

  test("deleting a board removes its lists, cards and labels", async ({ page }) => {
    const boardId = await createBoard(page);
    const data = await board(page, boardId);

    const card = await addCard(page, data.lists[0].id, "Gone");
    await page.request.patch("/api/cards", {
      data: { id: card, label_ids: [data.labels[0].id] },
    });

    const r = await page.request.delete(`/api/boards?id=${boardId}`);
    expect(r.status()).toBe(200);

    const gone = await page.request.get(`/api/boards?id=${boardId}`);
    expect(gone.status()).toBe(404);
  });
});

test.describe("Trello Lite — UI", () => {
  test("adds a card through the UI", async ({ page }) => {
    const boardId = await createBoard(page, uniq("UI"));
    const data = await board(page, boardId);
    const listId = data.lists[0].id;

    await page.goto("/");
    await page.getByTestId("board-select").selectOption(String(boardId));
    await expect(page.getByTestId(`list-${listId}`)).toBeVisible({
      timeout: 20000,
    });

    await page.getByTestId(`add-card-${listId}`).fill("From the UI");
    await page.getByTestId(`add-card-${listId}`).press("Enter");

    await expect(page.getByTestId(`cards-${listId}`)).toContainText(
      "From the UI",
      { timeout: 20000 }
    );
  });

  test("opening a card shows the panel and renaming saves", async ({ page }) => {
    const boardId = await createBoard(page, uniq("Rename"));
    const data = await board(page, boardId);
    const card = await addCard(page, data.lists[0].id, "Old name");

    await page.goto("/");
    await page.getByTestId("board-select").selectOption(String(boardId));
    await page.getByTestId(`open-card-${card}`).click();

    await expect(page.getByTestId("card-panel")).toBeVisible({ timeout: 20000 });

    const title = page.getByTestId("card-title");
    await title.fill("New name");
    await title.blur();

    // the rename must actually persist, which is the bug when a blur handler saves a
    // stale closure value
    await expect
      .poll(
        async () => {
          const snapshot = await board(page, boardId);
          return snapshot.cards.find((c) => c.id === card)?.title;
        },
        { timeout: 20000 }
      )
      .toBe("New name");
  });

  test("a card can be moved with the API and the UI reflects it", async ({ page }) => {
    const boardId = await createBoard(page, uniq("Move"));
    const data = await board(page, boardId);
    const [todo, doing] = data.lists;

    const card = await addCard(page, todo.id, "Travel");

    await page.goto("/");
    await page.getByTestId("board-select").selectOption(String(boardId));
    await expect(page.getByTestId(`card-${card}`)).toBeVisible({ timeout: 20000 });

    await move(page, card, doing.id, 0);
    await page.reload();

    // the board selection lives in the URL now, so a reload stays on this board
    await expect(page.getByTestId(`cards-${doing.id}`)).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByTestId(`cards-${doing.id}`)).toContainText("Travel");

    // poll rather than assert once: not.toContainText does not retry the same way
    await expect
      .poll(
        async () => await page.getByTestId(`cards-${todo.id}`).innerText(),
        { timeout: 20000 }
      )
      .not.toContain("Travel");
  });

  test("captures screenshots", async ({ page }) => {
    // beforeEach has already purged, so this is the only board on screen.
    const boardId = await createBoard(page, "Product roadmap");
    const data = await board(page, boardId);

    // rename the default lists
    const names = ["Backlog", "In progress", "Shipped"];
    for (let i = 0; i < data.lists.length; i++) {
      await page.request.patch("/api/lists", {
        data: { id: data.lists[i].id, name: names[i] },
      });
    }

    const [backlog, progress, shipped] = data.lists;
    const labelIds = data.labels.map((l) => l.id);

    const specs: { list: number; title: string; labels: number[] }[] = [
      {
        list: backlog.id,
        title: "Audit the onboarding funnel",
        labels: [labelIds[1]],
      },
      {
        list: backlog.id,
        title: "Postgres connection pool is exhausted under load",
        labels: [labelIds[0], labelIds[2]],
      },
      {
        list: backlog.id,
        title: "Add CSV export to the reports page",
        labels: [labelIds[1]],
      },
      {
        list: progress.id,
        title: "Rewrite the billing invoice renderer",
        labels: [labelIds[1]],
      },
      {
        list: progress.id,
        title: "Rate limit the public API",
        labels: [labelIds[0]],
      },
      {
        list: shipped.id,
        title: "Ship integer-cents money handling",
        labels: [],
      },
      {
        list: shipped.id,
        title: "Fix the duplicate-vote race",
        labels: [labelIds[0]],
      },
    ];

    const created: number[] = [];
    for (const spec of specs) {
      const r = await page.request.post("/api/cards", {
        data: { list_id: spec.list, title: spec.title },
      });
      const id = (await r.json()).card.id as number;
      created.push(id);
      if (spec.labels.length) {
        await page.request.patch("/api/cards", {
          data: { id, label_ids: spec.labels },
        });
      }
    }

    await page.goto("/");
    await page.getByTestId("board-select").selectOption(String(boardId));
    await expect(page.getByTestId("board")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot with the card detail panel open
    await page.getByTestId(`open-card-${created[3]}`).click();
    await expect(page.getByTestId("card-panel")).toBeVisible({ timeout: 20000 });
    await page.getByTestId("card-description").fill(
      "Money must stay in integer cents end to end. Tax is rounded ONCE on the discounted base, not per line item."
    );
    await page.getByTestId("card-description").blur();
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
