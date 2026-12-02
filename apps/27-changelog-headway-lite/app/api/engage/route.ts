import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

/** Emoji reactions on a published entry, from an embed widget. */
export async function POST(req: Request) {
  try {
    const body = await readJson<{ entry_id?: number; emoji?: string }>(req);

    const entryId = Number(body.entry_id);
    if (!Number.isInteger(entryId)) return badRequest("entry_id is required");

    const emoji = String(body.emoji ?? "").trim();
    if (!emoji) return badRequest("an emoji is required");
    if ([...emoji].length > 4) return badRequest("that is not an emoji");

    const d = db();
    const entry = d
      .prepare("SELECT status FROM entries WHERE id = ?")
      .get(entryId) as { status: string } | undefined;
    if (!entry) return notFound("entry not found");

    // A draft is not public, so it cannot receive a public reaction.
    if (entry.status !== "published") {
      return badRequest("that entry is not published");
    }

    d.prepare(
      `INSERT INTO reactions (entry_id, emoji, count) VALUES (?, ?, 1)
       ON CONFLICT(entry_id, emoji) DO UPDATE SET count = count + 1`
    ).run(entryId, emoji);

    const reactions = d
      .prepare("SELECT emoji, count FROM reactions WHERE entry_id = ? ORDER BY emoji ASC")
      .all(entryId);

    return NextResponse.json({ reactions }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

/** Newsletter signup from the widget. */
export async function PUT(req: Request) {
  try {
    const body = await readJson<{ feed_id?: number; email?: string }>(req);

    const feedId = Number(body.feed_id);
    if (!Number.isInteger(feedId)) return badRequest("feed_id is required");

    const email = String(body.email ?? "").trim().toLowerCase();
    // Deliberately loose: a strict RFC 5322 regex rejects real addresses, and the only
    // thing that actually verifies an address is sending mail to it.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return badRequest("that does not look like an email address");
    }
    if (email.length > 200) return badRequest("email too long");

    const d = db();
    if (!d.prepare("SELECT id FROM feeds WHERE id = ?").get(feedId)) {
      return notFound("changelog not found");
    }

    d.prepare(
      "INSERT OR IGNORE INTO subscribers (feed_id, email) VALUES (?, ?)"
    ).run(feedId, email);

    const count = d
      .prepare("SELECT COUNT(*) AS n FROM subscribers WHERE feed_id = ?")
      .get(feedId) as { n: number };

    // Never reveal whether the address was already subscribed: that turns this endpoint
    // into a way to test whether somebody is on a list.
    return NextResponse.json({ subscribed: true, count: count.n }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
