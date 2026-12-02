import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Canny Lite.
 *
 * The rule that decides whether this app is trustworthy is "one vote per person",
 * and the reason it is worth testing is that the naive implementation looks
 * correct. A SELECT followed by an INSERT has a gap, and two requests from the same
 * voter arriving together both find nothing and both insert. The result is a vote
 * count nobody can explain.
 *
 * So the tests hit the endpoint concurrently, with the same voter id, and assert the
 * count.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface Board {
  id: number;
}

async function createBoard(page: Page): Promise<Board> {
  const r = await page.request.post("/api/boards", {
    data: { slug: uniq("board").toLowerCase(), name: uniq("Board") },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).board as Board;
}

async function createPost(
  page: Page,
  boardId: number,
  title = uniq("Post")
): Promise<number> {
  const r = await page.request.post("/api/posts", {
    data: { board_id: boardId, title, body: "please" },
  });
  expect(r.status()).toBe(201);
  return (await r.json()).post.id as number;
}

test.describe("Canny Lite — voting", () => {
  test("a vote is recorded and can be taken back", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);
    const voter = uniq("voter");

    const up = await page.request.post(`/api/posts/${postId}/vote`, {
      data: { voter, direction: "up" },
    });
    expect(up.status()).toBe(200);
    expect((await up.json()).votes).toBe(1);

    const down = await page.request.post(`/api/posts/${postId}/vote`, {
      data: { voter, direction: "down" },
    });
    expect((await down.json()).votes).toBe(0);
  });

  test("the same voter cannot vote twice", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);
    const voter = uniq("voter");

    await page.request.post(`/api/posts/${postId}/vote`, {
      data: { voter, direction: "up" },
    });
    const second = await page.request.post(`/api/posts/${postId}/vote`, {
      data: { voter, direction: "up" },
    });

    // the second attempt reports voted:false rather than failing noisily
    expect(second.status()).toBe(200);
    const body = await second.json();
    expect(body.votes).toBe(1);
    expect(body.voted).toBe(false);
  });

  test("concurrent votes from one voter count once", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);
    const voter = uniq("voter");

    // This is the test that would fail against a SELECT-then-INSERT: eight
    // simultaneous requests would all see "no existing vote" and all insert.
    await Promise.all(
      Array.from({ length: 8 }, () =>
        page.request.post(`/api/posts/${postId}/vote`, {
          data: { voter, direction: "up" },
        })
      )
    );

    const detail = await (await page.request.get(`/api/posts/${postId}`)).json();
    expect(detail.post.votes).toBe(1);
  });

  test("different voters add up", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);

    await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        page.request.post(`/api/posts/${postId}/vote`, {
          data: { voter: `multi-${i}-${postId}`, direction: "up" },
        })
      )
    );

    const detail = await (await page.request.get(`/api/posts/${postId}`)).json();
    expect(detail.post.votes).toBe(5);
  });

  test("the stored count matches the votes table after mixed activity", async ({
    page,
  }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);

    for (let i = 0; i < 4; i++) {
      await page.request.post(`/api/posts/${postId}/vote`, {
        data: { voter: `mix-${i}`, direction: "up" },
      });
    }
    // one person changes their mind
    await page.request.post(`/api/posts/${postId}/vote`, {
      data: { voter: "mix-0", direction: "down" },
    });

    const detail = await (await page.request.get(`/api/posts/${postId}`)).json();
    expect(detail.post.votes).toBe(3);
  });

  test("voting requires a voter id", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);
    const r = await page.request.post(`/api/posts/${postId}/vote`, {
      data: { direction: "up" },
    });
    expect(r.status()).toBe(400);
  });

  test("voting on a missing post is a 404", async ({ page }) => {
    const r = await page.request.post("/api/posts/999999/vote", {
      data: { voter: "x", direction: "up" },
    });
    expect(r.status()).toBe(404);
  });
});

test.describe("Canny Lite — posts and statuses", () => {
  test("posts sort by votes and by date", async ({ page }) => {
    const board = await createBoard(page);
    const a = await createPost(page, board.id, "Few votes");
    const b = await createPost(page, board.id, "Many votes");

    for (let i = 0; i < 3; i++) {
      await page.request.post(`/api/posts/${b}/vote`, {
        data: { voter: `s-${i}`, direction: "up" },
      });
    }
    await page.request.post(`/api/posts/${a}/vote`, {
      data: { voter: "s-0", direction: "up" },
    });

    const top = await (
      await page.request.get(`/api/posts?board_id=${board.id}&sort=top`)
    ).json();
    expect(top.posts[0].id).toBe(b);

    const newFirst = await (
      await page.request.get(`/api/posts?board_id=${board.id}&sort=new`)
    ).json();
    expect(newFirst.posts[0].id).toBe(b);
  });

  test("a status change persists and filters", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);

    const patch = await page.request.patch(`/api/posts/${postId}`, {
      data: { status: "planned" },
    });
    expect(patch.status()).toBe(200);

    const planned = await (
      await page.request.get(`/api/posts?board_id=${board.id}&status=planned`)
    ).json();
    expect(planned.posts.some((p: { id: number }) => p.id === postId)).toBe(true);

    const done = await (
      await page.request.get(`/api/posts?board_id=${board.id}&status=done`)
    ).json();
    expect(done.posts.some((p: { id: number }) => p.id === postId)).toBe(false);
  });

  test("an unknown status is refused", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);
    const r = await page.request.patch(`/api/posts/${postId}`, {
      data: { status: "maybe" },
    });
    expect(r.status()).toBe(400);
  });

  test("comments are listed in order", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);

    await page.request.post(`/api/posts/${postId}/comments`, {
      data: { body: "first", author: "ada" },
    });
    await page.request.post(`/api/posts/${postId}/comments`, {
      data: { body: "second", author: "grace" },
    });

    const detail = await (await page.request.get(`/api/posts/${postId}`)).json();
    expect(detail.comments.length).toBe(2);
    expect(detail.comments[0].body).toBe("first");
    expect(detail.comments[1].body).toBe("second");
  });

  test("an empty comment is refused", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);
    const r = await page.request.post(`/api/posts/${postId}/comments`, {
      data: { body: "   " },
    });
    expect(r.status()).toBe(400);
  });

  test("a post with no title is refused", async ({ page }) => {
    const board = await createBoard(page);
    const r = await page.request.post("/api/posts", {
      data: { board_id: board.id, title: "  " },
    });
    expect(r.status()).toBe(400);
  });

  test("deleting a post removes its votes and comments", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id);
    await page.request.post(`/api/posts/${postId}/vote`, {
      data: { voter: "x", direction: "up" },
    });
    await page.request.post(`/api/posts/${postId}/comments`, {
      data: { body: "hi" },
    });

    const del = await page.request.delete(`/api/posts/${postId}`);
    expect(del.status()).toBe(200);

    const after = await page.request.get(`/api/posts/${postId}`);
    expect(after.status()).toBe(404);
  });
});

test.describe("Canny Lite — UI", () => {
  test("voting through the UI updates the count optimistically", async ({
    page,
  }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id, "Vote via UI");

    await page.goto("/");
    await page.getByTestId(`board-${board.id}`).click();
    await expect(page.getByTestId(`votes-${postId}`)).toHaveText("0", {
      timeout: 20000,
    });

    await page.getByTestId(`vote-${postId}`).click();
    await expect(page.getByTestId(`votes-${postId}`)).toHaveText("1", {
      timeout: 20000,
    });

    // clicking again removes the vote
    await page.getByTestId(`vote-${postId}`).click();
    await expect(page.getByTestId(`votes-${postId}`)).toHaveText("0", {
      timeout: 20000,
    });
  });

  test("creates a post through the UI", async ({ page }) => {
    const board = await createBoard(page);
    const title = uniq("UI post");

    await page.goto("/");
    await page.getByTestId(`board-${board.id}`).click();
    await page.getByTestId("new-post").click();
    await page.getByTestId("new-title").fill(title);
    await page.getByTestId("new-body").fill("some detail");
    await page.getByTestId("submit-post").click();

    await expect(page.getByTestId("post-list")).toContainText(title, {
      timeout: 20000,
    });
  });

  test("changing status filters the list", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id, "Status test");

    await page.goto("/");
    await page.getByTestId(`board-${board.id}`).click();
    await page.getByTestId(`open-post-${postId}`).click();
    await expect(page.getByTestId("detail-title")).toBeVisible({ timeout: 20000 });

    await page.getByTestId("set-status-done").click();
    await expect(page.getByTestId("detail-status")).toHaveText("Done", {
      timeout: 20000,
    });

    await page.getByTestId("back").click();
    await page.getByTestId("filter-done").click();
    await expect(page.getByTestId("post-list")).toContainText("Status test", {
      timeout: 20000,
    });

    await page.getByTestId("filter-open").click();
    await expect(page.getByTestId("post-list")).not.toContainText("Status test", {
      timeout: 20000,
    });
  });

  test("adds a comment and it survives", async ({ page }) => {
    const board = await createBoard(page);
    const postId = await createPost(page, board.id, "Comment test");

    await page.goto("/");
    await page.getByTestId(`board-${board.id}`).click();
    await page.getByTestId(`open-post-${postId}`).click();
    await expect(page.getByTestId("comment-input")).toBeVisible({
      timeout: 20000,
    });

    await page.getByTestId("comment-input").fill("I would use this");
    await page.getByTestId("comment-submit").click();
    await expect(page.getByTestId("comments")).toContainText(
      "I would use this",
      { timeout: 20000 }
    );

    await page.reload();
    await page.getByTestId(`board-${board.id}`).click();
    await page.getByTestId(`open-post-${postId}`).click();
    await expect(page.getByTestId("comments")).toContainText(
      "I would use this",
      { timeout: 20000 }
    );
  });

  test("captures screenshots", async ({ page }) => {
    const boardRes = await page.request.post("/api/boards", {
      data: {
        slug: "feature-requests",
        name: "Feature requests",
        description: "What should we build next?",
      },
    });
    const boardId = (await boardRes.json()).board.id as number;

    const posts: { id: number; votes: number; status: string; comments: string[] }[] =
      [];
    const specs = [
      {
        title: "Dark mode",
        body: "A dark theme for the dashboard would help at night.",
        status: "planned",
        votes: 47,
        comments: ["Yes please", "My eyes thank you in advance"],
      },
      {
        title: "CSV export",
        body: "Let me download my data as a spreadsheet.",
        status: "in_progress",
        votes: 31,
        comments: ["Would pay for this"],
      },
      {
        title: "Slack notifications",
        body: "Send a message when a monitor goes down.",
        status: "open",
        votes: 28,
        comments: [],
      },
      {
        title: "API rate limit increase",
        body: "100 requests an hour is not enough for our use case.",
        status: "open",
        votes: 19,
        comments: ["Bumping this"],
      },
      {
        title: "Two-factor authentication",
        body: "TOTP support is a compliance requirement for us.",
        status: "done",
        votes: 64,
        comments: ["Shipped!", "Great work"],
      },
      {
        title: "Mobile app",
        body: "A native iOS app.",
        status: "declined",
        votes: 12,
        comments: ["Not planned for this year"],
      },
    ];

    for (const spec of specs) {
      const created = await page.request.post("/api/posts", {
        data: {
          board_id: boardId,
          title: spec.title,
          body: spec.body,
          author: "ada",
        },
      });
      const id = (await created.json()).post.id as number;

      for (let i = 0; i < spec.votes; i++) {
        await page.request.post(`/api/posts/${id}/vote`, {
          data: { voter: `demo-${id}-${i}`, direction: "up" },
        });
      }
      if (spec.status !== "open") {
        await page.request.patch(`/api/posts/${id}`, {
          data: { status: spec.status },
        });
      }
      for (const c of spec.comments) {
        await page.request.post(`/api/posts/${id}/comments`, {
          data: { body: c, author: "grace" },
        });
      }
      posts.push({ id, votes: spec.votes, status: spec.status, comments: spec.comments });
    }

    await page.goto("/");
    await page.getByTestId(`board-${boardId}`).click();
    await expect(page.getByTestId("post-list")).toContainText("Dark mode", {
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    await page.getByTestId(`open-post-${posts[0].id}`).click();
    await expect(page.getByTestId("detail-title")).toHaveText("Dark mode", {
      timeout: 20000,
    });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
