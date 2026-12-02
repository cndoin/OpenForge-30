import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    // Number("") is 0 and Number.isInteger(0) is true, so the old form filtered the
    // list to feed_id = 0 for every unfiltered request and returned nothing. The
    // counts in the same response were correct, which made it look like a rendering
    // bug rather than a query bug.
    const rawFeedId = url.searchParams.get("feed_id");
    const feedId =
      rawFeedId === null || rawFeedId.trim() === "" ? NaN : Number(rawFeedId);
    const onlyUnread = url.searchParams.get("unread") === "1";
    const onlyStarred = url.searchParams.get("starred") === "1";
    const search = (url.searchParams.get("q") ?? "").trim();

    const where: string[] = [];
    const params: unknown[] = [];

    if (Number.isInteger(feedId)) {
      where.push("i.feed_id = ?");
      params.push(feedId);
    }
    if (onlyUnread) where.push("i.read = 0");
    if (onlyStarred) where.push("i.starred = 1");
    if (search) {
      where.push("(i.title LIKE ? OR i.summary LIKE ?)");
      params.push(`%${search}%`, `%${search}%`);
    }

    const items = db()
      .prepare(
        `SELECT i.*, f.title AS feed_title
         FROM items i JOIN feeds f ON f.id = i.feed_id
         ${where.length ? "WHERE " + where.join(" AND ") : ""}
         ORDER BY COALESCE(i.published_at, '') DESC, i.id DESC
         LIMIT 200`
      )
      .all(...params);

    const counts = db()
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM items) AS total,
           (SELECT COUNT(*) FROM items WHERE read = 0) AS unread,
           (SELECT COUNT(*) FROM items WHERE starred = 1) AS starred`
      )
      .get();

    return NextResponse.json({ items, counts });
  } catch (err) {
    return handle(err);
  }
}

/** Mark one item or every visible item read, or toggle a star. */
export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      action?: string;
      all?: boolean;
    }>(req);

    const d = db();

    if (body.action === "read_all") {
      const info = d.prepare("UPDATE items SET read = 1 WHERE read = 0").run();
      return NextResponse.json({ updated: info.changes });
    }

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("item id is required");

    if (!d.prepare("SELECT id FROM items WHERE id = ?").get(id)) {
      return badRequest("item not found");
    }

    if (body.action === "star") {
      d.prepare("UPDATE items SET starred = 1 - starred WHERE id = ?").run(id);
    } else if (body.action === "unread") {
      d.prepare("UPDATE items SET read = 0 WHERE id = ?").run(id);
    } else {
      d.prepare("UPDATE items SET read = 1 WHERE id = ?").run(id);
    }

    const item = d.prepare("SELECT * FROM items WHERE id = ?").get(id);
    return NextResponse.json({ item });
  } catch (err) {
    return handle(err);
  }
}
