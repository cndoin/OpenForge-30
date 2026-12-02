import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Excalidraw Lite.
 *
 * The drawing is driven with real pointer events on the real SVG, not by pushing
 * elements into state. That matters because the interesting failures here are all
 * in the interaction: a drag that produces a zero-size shape, a click that creates
 * a phantom element, a save that never reaches the server.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

async function createBoard(page: Page, name: string): Promise<number> {
  const r = await page.request.post("/api/boards", {
    data: { name, data: [] },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).board.id as number;
}

/** Drag on the canvas from one point to another, in canvas coordinates. */
async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number }
) {
  const canvas = page.getByTestId("canvas");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("canvas has no box");

  await page.mouse.move(box.x + from.x, box.y + from.y);
  await page.mouse.down();
  // a couple of intermediate moves, because a single jump can be coalesced
  await page.mouse.move(box.x + (from.x + to.x) / 2, box.y + (from.y + to.y) / 2);
  await page.mouse.move(box.x + to.x, box.y + to.y);
  await page.mouse.up();
}

test.describe("Excalidraw Lite — API validation", () => {
  test("rejects a non-array payload", async ({ page }) => {
    const r = await page.request.post("/api/boards", {
      data: { name: "bad", data: "not an array" },
    });
    expect(r.status()).toBe(400);
  });

  test("rejects an unknown element type", async ({ page }) => {
    const r = await page.request.post("/api/boards", {
      data: {
        name: "bad",
        data: [{ id: "a", type: "hexagon", x: 0, y: 0, width: 10, height: 10 }],
      },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/unknown type/i);
  });

  test("rejects duplicate element ids", async ({ page }) => {
    const el = { id: "same", type: "rectangle", x: 0, y: 0, width: 10, height: 10 };
    const r = await page.request.post("/api/boards", {
      data: { name: "dupe", data: [el, { ...el, x: 20 }] },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/duplicate/i);
  });

  test("rejects non-numeric geometry", async ({ page }) => {
    const r = await page.request.post("/api/boards", {
      data: {
        name: "nan",
        data: [{ id: "x", type: "rectangle", x: "left", y: 0, width: 10, height: 10 }],
      },
    });
    expect(r.status()).toBe(400);
  });

  test("rejects an element with no id", async ({ page }) => {
    const r = await page.request.post("/api/boards", {
      data: {
        name: "noid",
        data: [{ type: "rectangle", x: 0, y: 0, width: 10, height: 10 }],
      },
    });
    expect(r.status()).toBe(400);
  });
});

test.describe("Excalidraw Lite — drawing", () => {
  test("draws a rectangle and it persists after reload", async ({ page }) => {
    const id = await createBoard(page, uniq("draw"));
    await page.goto("/");
    await page.getByTestId(`board-${id}`).click();

    await page.getByTestId("tool-rectangle").click();
    await drag(page, { x: 120, y: 120 }, { x: 260, y: 210 });

    await expect(page.locator("[data-el-id]")).toHaveCount(1, { timeout: 15000 });
    await page.getByTestId("save").click();

    await expect
      .poll(
        async () => {
          const b = await (await page.request.get(`/api/boards/${id}`)).json();
          return b.board.data.length as number;
        },
        { timeout: 15000 }
      )
      .toBe(1);

    await page.reload();
    await page.getByTestId(`board-${id}`).click();
    await expect(page.locator("[data-el-id]")).toHaveCount(1, { timeout: 15000 });
  });

  test("draws each shape type", async ({ page }) => {
    const id = await createBoard(page, uniq("shapes"));
    await page.goto("/");
    await page.getByTestId(`board-${id}`).click();

    for (const [tool, x] of [
      ["rectangle", 80],
      ["ellipse", 200],
      ["diamond", 320],
      ["line", 440],
      ["arrow", 560],
    ] as const) {
      await page.getByTestId(`tool-${tool}`).click();
      await drag(page, { x, y: 100 }, { x: x + 70, y: 180 });
    }

    await expect(page.locator("[data-el-id]")).toHaveCount(5, { timeout: 15000 });
    await page.getByTestId("save").click();
    await expect
      .poll(
        async () => {
          const b = await (await page.request.get(`/api/boards/${id}`)).json();
          return b.data?.board?.data?.length ?? b.board.data.length;
        },
        { timeout: 15000 }
      )
      .toBe(5);
  });

  test("a click with no drag creates nothing", async ({ page }) => {
    const id = await createBoard(page, uniq("click"));
    await page.goto("/");
    await page.getByTestId(`board-${id}`).click();

    await page.getByTestId("tool-rectangle").click();
    const canvas = page.getByTestId("canvas");
    const box = (await canvas.boundingBox())!;
    await page.mouse.click(box.x + 200, box.y + 200);

    // a 0x0 element would be invisible and unselectable: the worst outcome
    await expect(page.locator("[data-el-id]")).toHaveCount(0);
  });

  test("undo removes the last element", async ({ page }) => {
    const id = await createBoard(page, uniq("undo"));
    await page.goto("/");
    await page.getByTestId(`board-${id}`).click();

    await page.getByTestId("tool-rectangle").click();
    await drag(page, { x: 100, y: 100 }, { x: 180, y: 160 });
    await expect(page.locator("[data-el-id]")).toHaveCount(1);

    await page.getByTestId("undo").click();
    await expect(page.locator("[data-el-id]")).toHaveCount(0);
  });

  test("selects and deletes an element", async ({ page }) => {
    const id = await createBoard(page, uniq("delete"));
    await page.goto("/");
    await page.getByTestId(`board-${id}`).click();

    await page.getByTestId("tool-rectangle").click();
    await drag(page, { x: 100, y: 100 }, { x: 220, y: 200 });
    await expect(page.locator("[data-el-id]")).toHaveCount(1);

    // click the shape itself to select it
    const canvas = page.getByTestId("canvas");
    const box = (await canvas.boundingBox())!;
    await page.getByTestId("tool-select").click();
    await page.mouse.click(box.x + 140, box.y + 150);

    await page.getByTestId("delete-element").click();
    await expect(page.locator("[data-el-id]")).toHaveCount(0);
  });

  test("the board name is persisted", async ({ page }) => {
    const id = await createBoard(page, uniq("rename"));
    await page.goto("/");
    await page.getByTestId(`board-${id}`).click();

    const newName = uniq("renamed");
    await page.getByTestId("board-name").fill(newName);
    await page.getByTestId("board-name").blur();
    await page.waitForTimeout(800);

    const b = await (await page.request.get(`/api/boards/${id}`)).json();
    expect(b.board.name).toBe(newName);

    await page.reload();
    await expect(
      page.getByTestId(`board-${id}`)
    ).toContainText(newName, { timeout: 15000 });
  });

  test("creates a board through the UI", async ({ page }) => {
    await page.goto("/");
    const before = await (await page.request.get("/api/boards")).json();
    await page.getByTestId("new-board").click();
    await expect
      .poll(
        async () => {
          const now = await (await page.request.get("/api/boards")).json();
          return now.boards.length as number;
        },
        { timeout: 15000 }
      )
      .toBe(before.boards.length + 1);
  });

  test("deleting a board removes it", async ({ page }) => {
    const id = await createBoard(page, uniq("doomed"));
    const del = await page.request.delete(`/api/boards/${id}`);
    expect(del.status()).toBe(200);

    const again = await page.request.get(`/api/boards/${id}`);
    expect(again.status()).toBe(404);
  });
});

test.describe("Excalidraw Lite — screenshots", () => {
  test("captures a board with a real drawing", async ({ page }) => {
    const id = await createBoard(page, "architecture sketch");
    await page.goto("/");
    await page.getByTestId(`board-${id}`).click();

    await page.getByTestId("tool-rectangle").click();
    await drag(page, { x: 80, y: 80 }, { x: 240, y: 170 });

    await page.getByTestId("tool-ellipse").click();
    await drag(page, { x: 360, y: 80 }, { x: 520, y: 170 });

    await page.getByTestId("tool-diamond").click();
    await drag(page, { x: 640, y: 80 }, { x: 780, y: 170 });

    await page.getByTestId("colour-34d399").click();
    await page.getByTestId("tool-arrow").click();
    await drag(page, { x: 245, y: 125 }, { x: 355, y: 125 });

    await page.getByTestId("colour-60a5fa").click();
    await page.getByTestId("tool-arrow").click();
    await drag(page, { x: 525, y: 125 }, { x: 635, y: 125 });

    await page.getByTestId("save").click();
    await page.waitForTimeout(700);

    await expect(page.locator("[data-el-id]")).toHaveCount(5);
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: selection state, which shows the hit-testing works
    await page.getByTestId("tool-select").click();
    const box = (await page.getByTestId("canvas").boundingBox())!;
    await page.mouse.click(box.x + 160, box.y + 125);
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
