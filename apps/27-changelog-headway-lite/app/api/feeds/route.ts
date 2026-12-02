import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  buildEmbedScript,
  buildEmbedSnippet,
  parseBody,
  slugify,
  uniqueSlug,
} from "@/lib/changelog";

export const dynamic = "force-dynamic";

function originOf(req: Request): string {
  const url = new URL(req.url);
  // An explicit env var wins, because behind a proxy the request origin is the internal
  // one and a widget pointed at it would fail on the customer's page.
  const configured = process.env.PUBLIC_ORIGIN;
  if (configured) return configured.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}`;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    const d = db();

    if (Number.isInteger(id)) {
      const feed = d.prepare("SELECT * FROM feeds WHERE id = ?").get(id) as
        | { id: number; name: string; slug: string; description: string; accent: string }
        | undefined;
      if (!feed) return notFound("changelog not found");

      const entries = d
        .prepare(
          `SELECT * FROM entries WHERE feed_id = ? ORDER BY
             CASE WHEN published_at IS NULL THEN 0 ELSE 1 END DESC,
             published_at DESC, id DESC`
        )
        .all(id) as {
        id: number;
        title: string;
        body: string;
        status: string;
        kind: string;
        published_at: string | null;
        updated_at: string;
      }[];

      const reactions = d
        .prepare(
          `SELECT r.entry_id, r.emoji, r.count FROM reactions r
           JOIN entries e ON e.id = r.entry_id WHERE e.feed_id = ?`
        )
        .all(id) as { entry_id: number; emoji: string; count: number }[];

      const byEntry = new Map<number, { emoji: string; count: number }[]>();
      for (const reaction of reactions) {
        const list = byEntry.get(reaction.entry_id) ?? [];
        list.push({ emoji: reaction.emoji, count: reaction.count });
        byEntry.set(reaction.entry_id, list);
      }

      const subscribers = d
        .prepare("SELECT COUNT(*) AS n FROM subscribers WHERE feed_id = ?")
        .get(id) as { n: number };

      return NextResponse.json({
        feed,
        entries: entries.map((e) => ({
          ...e,
          blocks: parseBody(e.body),
          reactions: byEntry.get(e.id) ?? [],
        })),
        subscriber_count: subscribers.n,
        embed: {
          script: buildEmbedScript(originOf(req), feed),
          snippet: buildEmbedSnippet(originOf(req), feed),
        },
      });
    }

    const feeds = d
      .prepare(
        `SELECT f.*,
                (SELECT COUNT(*) FROM entries e WHERE e.feed_id = f.id AND e.status = 'published') AS published_count,
                (SELECT COUNT(*) FROM entries e WHERE e.feed_id = f.id AND e.status = 'draft') AS draft_count
         FROM feeds f ORDER BY f.id ASC`
      )
      .all();

    return NextResponse.json({ feeds });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string; description?: string; accent?: string }>(
      req
    );

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a name is required");
    if (name.length > 120) return badRequest("name too long");

    const d = db();
    if (d.prepare("SELECT id FROM feeds WHERE name = ?").get(name)) {
      return badRequest("a changelog with that name already exists");
    }

    const taken = new Set(
      (d.prepare("SELECT slug FROM feeds").all() as { slug: string }[]).map(
        (r) => r.slug
      )
    );
    const slug = uniqueSlug(slugify(name), taken);

    const accent = /^#[0-9a-fA-F]{6}$/.test(String(body.accent))
      ? String(body.accent)
      : "#3b82f6";

    const info = d
      .prepare("INSERT INTO feeds (name, slug, description, accent) VALUES (?, ?, ?, ?)")
      .run(name, slug, String(body.description ?? "").slice(0, 500), accent);

    const feed = d.prepare("SELECT * FROM feeds WHERE id = ?").get(
      info.lastInsertRowid
    );
    return NextResponse.json({ feed }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("changelog id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM feeds WHERE id = ?").get(id)) {
      return notFound("changelog not found");
    }

    // Explicit child deletion: SQLite only honours ON DELETE CASCADE with
    // PRAGMA foreign_keys on, which this connection does not set.
    d.prepare(
      "DELETE FROM reactions WHERE entry_id IN (SELECT id FROM entries WHERE feed_id = ?)"
    ).run(id);
    d.prepare("DELETE FROM entries WHERE feed_id = ?").run(id);
    d.prepare("DELETE FROM subscribers WHERE feed_id = ?").run(id);
    d.prepare("DELETE FROM feeds WHERE id = ?").run(id);

    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
