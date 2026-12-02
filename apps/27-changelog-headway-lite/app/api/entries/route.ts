import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  normalisePublishedAt,
  parseBody,
  validateKind,
  validateStatus,
} from "@/lib/changelog";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      feed_id?: number;
      title?: string;
      body?: string;
      status?: string;
      kind?: string;
      published_at?: string;
    }>(req);

    const feedId = Number(body.feed_id);
    if (!Number.isInteger(feedId)) return badRequest("feed_id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM feeds WHERE id = ?").get(feedId)) {
      return notFound("changelog not found");
    }

    const title = String(body.title ?? "").trim();
    if (!title) return badRequest("a title is required");
    if (title.length > 200) return badRequest("title too long");

    const status = validateStatus(body.status);
    const kind = validateKind(body.kind);
    const publishedAt = normalisePublishedAt(body.published_at, status);

    const info = d
      .prepare(
        `INSERT INTO entries (feed_id, title, body, status, kind, published_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        feedId,
        title.slice(0, 200),
        String(body.body ?? "").slice(0, 20000),
        status,
        kind,
        publishedAt
      );

    const entry = d
      .prepare("SELECT * FROM entries WHERE id = ?")
      .get(info.lastInsertRowid) as { id: number; body: string };

    return NextResponse.json(
      { entry: { ...entry, blocks: parseBody(entry.body) } },
      { status: 201 }
    );
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      title?: string;
      body?: string;
      status?: string;
      kind?: string;
      published_at?: string;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("entry id is required");

    const d = db();
    const existing = d.prepare("SELECT * FROM entries WHERE id = ?").get(id) as
      | { id: number; status: string; body: string }
      | undefined;
    if (!existing) return notFound("entry not found");

    if (body.title !== undefined) {
      const title = String(body.title).trim();
      if (!title) return badRequest("title cannot be empty");
      d.prepare("UPDATE entries SET title = ? WHERE id = ?").run(title.slice(0, 200), id);
    }

    if (body.body !== undefined) {
      d.prepare("UPDATE entries SET body = ? WHERE id = ?").run(
        String(body.body).slice(0, 20000),
        id
      );
    }

    if (body.kind !== undefined) {
      d.prepare("UPDATE entries SET kind = ? WHERE id = ?").run(validateKind(body.kind), id);
    }

    if (body.status !== undefined) {
      const status = validateStatus(body.status);
      d.prepare("UPDATE entries SET status = ? WHERE id = ?").run(status, id);

      // Publishing dates the entry; unpublishing clears the date so a later re-publish
      // does not silently reuse a stale timestamp.
      if (status === "published") {
        const date =
          body.published_at !== undefined
            ? normalisePublishedAt(body.published_at, status)
            : new Date().toISOString();
        d.prepare("UPDATE entries SET published_at = ? WHERE id = ?").run(date, id);
      } else {
        d.prepare("UPDATE entries SET published_at = NULL WHERE id = ?").run(id);
      }
    } else if (body.published_at !== undefined) {
      const current = d.prepare("SELECT status FROM entries WHERE id = ?").get(id) as {
        status: string;
      };
      if (current.status === "published") {
        d.prepare("UPDATE entries SET published_at = ? WHERE id = ?").run(
          normalisePublishedAt(body.published_at, "published"),
          id
        );
      }
    }

    d.prepare("UPDATE entries SET updated_at = datetime('now') WHERE id = ?").run(id);

    const entry = d.prepare("SELECT * FROM entries WHERE id = ?").get(id) as {
      id: number;
      body: string;
    };
    return NextResponse.json({ entry: { ...entry, blocks: parseBody(entry.body) } });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("entry id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM entries WHERE id = ?").get(id)) {
      return notFound("entry not found");
    }

    d.prepare("DELETE FROM reactions WHERE entry_id = ?").run(id);
    d.prepare("DELETE FROM entries WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
