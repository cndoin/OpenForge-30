import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";
import { validateStatus, validateVoter } from "@/lib/votes";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const boardId = url.searchParams.get("board_id");
    const status = url.searchParams.get("status");
    const sort = url.searchParams.get("sort") ?? "top";
    const voter = validateVoter(url.searchParams.get("voter"));

    const where: string[] = [];
    const params: unknown[] = [];

    if (boardId) {
      const n = Number(boardId);
      if (!Number.isInteger(n)) return badRequest("bad board_id");
      where.push("p.board_id = ?");
      params.push(n);
    }

    const valid = status ? validateStatus(status) : null;
    if (valid) {
      where.push("p.status = ?");
      params.push(valid);
    }

    const order =
      sort === "new" ? "p.created_at DESC, p.id DESC" : "p.votes DESC, p.created_at DESC";

    const posts = db()
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comment_count,
                b.name AS board_name,
                b.slug AS board_slug
         FROM posts p JOIN boards b ON b.id = p.board_id
         ${where.length ? "WHERE " + where.join(" AND ") : ""}
         ORDER BY ${order}`
      )
      .all(...params) as (Record<string, unknown> & { id: number })[];

    // Which of these has the current visitor already voted for? One extra query
    // rather than one per post, and the UI needs it to draw the button correctly.
    let voted: number[] = [];
    if (voter) {
      const rows = db()
        .prepare(
          `SELECT post_id FROM votes WHERE voter = ?
           AND post_id IN (${posts.map(() => "?").join(",") || "NULL"})`
        )
        .all(voter, ...posts.map((p) => p.id)) as { post_id: number }[];
      voted = rows.map((r) => r.post_id);
    }

    return NextResponse.json({ posts, voted });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      board_id?: number;
      title?: string;
      body?: string;
      author?: string;
    }>(req);

    const boardId = Number(body.board_id);
    if (!Number.isInteger(boardId)) return badRequest("board_id is required");

    const title = String(body.title ?? "").trim();
    if (!title) return badRequest("a title is required");
    if (title.length > 200) return badRequest("title too long");

    const d = db();
    if (!d.prepare("SELECT id FROM boards WHERE id = ?").get(boardId)) {
      return badRequest("that board does not exist");
    }

    const info = d
      .prepare(
        "INSERT INTO posts (board_id, title, body, author) VALUES (?, ?, ?, ?)"
      )
      .run(
        boardId,
        title,
        String(body.body ?? "").slice(0, 5000),
        String(body.author ?? "").trim().slice(0, 120)
      );

    const post = d.prepare("SELECT * FROM posts WHERE id = ?").get(
      info.lastInsertRowid
    );
    return NextResponse.json({ post }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
