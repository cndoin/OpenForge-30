import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  faviconFor,
  normaliseUrl,
  normaliseTag,
  parseTags,
  validateTitle,
} from "@/lib/bookmarks";

export const dynamic = "force-dynamic";

/** Attach tags to bookmarks for a set of ids in one pass. */
function tagsForBookmarks(ids: number[]): Map<number, string[]> {
  const map = new Map<number, string[]>();
  if (ids.length === 0) return map;

  const rows = db()
    .prepare(
      `SELECT bt.bookmark_id, t.name
       FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id
       WHERE bt.bookmark_id IN (${ids.map(() => "?").join(",")})
       ORDER BY t.name ASC`
    )
    .all(...ids) as { bookmark_id: number; name: string }[];

  for (const row of rows) {
    const list = map.get(row.bookmark_id) ?? [];
    list.push(row.name);
    map.set(row.bookmark_id, list);
  }
  return map;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);

    // See lib/params note: Number(null) is 0 and Number.isInteger(0) is true, so a
    // bare Number(get(...)) turns "no filter" into "filter by id 0".
    const rawCollection = url.searchParams.get("collection_id");
    const collectionId =
      rawCollection === null || rawCollection.trim() === ""
        ? NaN
        : Number(rawCollection);

    const rawTag = url.searchParams.get("tag");
    const tag = rawTag && rawTag.trim() ? normaliseTag(rawTag) : null;

    const starred = url.searchParams.get("starred") === "1";
    const readLater = url.searchParams.get("read_later") === "1";
    const archived = url.searchParams.get("archived") === "1";
    const search = (url.searchParams.get("q") ?? "").trim();

    const where: string[] = [];
    const params: unknown[] = [];

    where.push(archived ? "b.archived = 1" : "b.archived = 0");

    if (Number.isInteger(collectionId)) {
      where.push("b.collection_id = ?");
      params.push(collectionId);
    }
    if (starred) where.push("b.starred = 1");
    if (readLater) where.push("b.read_later = 1");

    if (tag) {
      where.push(
        `b.id IN (SELECT bt.bookmark_id FROM bookmark_tags bt
                  JOIN tags t ON t.id = bt.tag_id WHERE t.name = ?)`
      );
      params.push(tag);
    }

    if (search) {
      where.push("(b.title LIKE ? OR b.url LIKE ? OR b.description LIKE ?)");
      const like = `%${search}%`;
      params.push(like, like, like);
    }

    const bookmarks = db()
      .prepare(
        `SELECT b.*, c.name AS collection_name, c.color AS collection_color
         FROM bookmarks b LEFT JOIN collections c ON c.id = b.collection_id
         WHERE ${where.join(" AND ")}
         ORDER BY b.created_at DESC, b.id DESC
         LIMIT 300`
      )
      .all(...params) as (Record<string, unknown> & { id: number })[];

    const tagMap = tagsForBookmarks(bookmarks.map((b) => b.id));

    const counts = db()
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM bookmarks WHERE archived = 0) AS total,
           (SELECT COUNT(*) FROM bookmarks WHERE starred = 1 AND archived = 0) AS starred,
           (SELECT COUNT(*) FROM bookmarks WHERE read_later = 1 AND archived = 0) AS read_later,
           (SELECT COUNT(*) FROM bookmarks WHERE archived = 1) AS archived`
      )
      .get();

    const tags = db()
      .prepare(
        `SELECT t.name, COUNT(bt.bookmark_id) AS n
         FROM tags t LEFT JOIN bookmark_tags bt ON bt.tag_id = t.id
         GROUP BY t.id HAVING n > 0 ORDER BY n DESC, t.name ASC`
      )
      .all();

    const collections = db()
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM bookmarks b WHERE b.collection_id = c.id AND b.archived = 0) AS count
         FROM collections c ORDER BY c.position ASC, c.name ASC`
      )
      .all();

    return NextResponse.json({
      bookmarks: bookmarks.map((b) => ({ ...b, tags: tagMap.get(b.id) ?? [] })),
      counts,
      tags,
      collections,
    });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      url?: string;
      title?: string;
      description?: string;
      collection_id?: number | null;
      tags?: string;
    }>(req);

    const check = normaliseUrl(String(body.url ?? ""));
    if (!check.ok) return badRequest(check.error!);

    const d = db();

    // The UNIQUE index on url is the real guard, but checking first lets the caller
    // get a useful message naming the existing bookmark instead of a constraint
    // error.
    const existing = d
      .prepare("SELECT id, title FROM bookmarks WHERE url = ?")
      .get(check.url!) as { id: number; title: string } | undefined;

    if (existing) {
      return NextResponse.json(
        {
          error: "you already saved that link",
          existing_id: existing.id,
          existing_title: existing.title,
        },
        { status: 409 }
      );
    }

    let collectionId: number | null = null;
    if (body.collection_id !== undefined && body.collection_id !== null) {
      const n = Number(body.collection_id);
      if (!Number.isInteger(n)) return badRequest("bad collection_id");
      if (!d.prepare("SELECT id FROM collections WHERE id = ?").get(n)) {
        return badRequest("that collection does not exist");
      }
      collectionId = n;
    }

    const title = validateTitle(String(body.title ?? ""), check.url!);
    const tagNames = parseTags(String(body.tags ?? ""));

    const create = d.transaction(() => {
      const info = d
        .prepare(
          `INSERT INTO bookmarks (collection_id, url, title, description, favicon, domain)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          collectionId,
          check.url!,
          title,
          String(body.description ?? "").slice(0, 2000),
          faviconFor(check.domain!),
          check.domain!
        );

      const bookmarkId = Number(info.lastInsertRowid);

      for (const name of tagNames) {
        d.prepare("INSERT OR IGNORE INTO tags (name) VALUES (?)").run(name);
        const tag = d.prepare("SELECT id FROM tags WHERE name = ?").get(name) as {
          id: number;
        };
        d.prepare(
          "INSERT OR IGNORE INTO bookmark_tags (bookmark_id, tag_id) VALUES (?, ?)"
        ).run(bookmarkId, tag.id);
      }

      return bookmarkId;
    });

    const id = create();
    // better-sqlite3 types .get() as unknown, so it has to be given a shape before
    // it can be spread
    const bookmark = d
      .prepare("SELECT * FROM bookmarks WHERE id = ?")
      .get(id) as Record<string, unknown>;
    return NextResponse.json(
      { bookmark: { ...bookmark, tags: tagNames } },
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
      starred?: boolean;
      read_later?: boolean;
      archived?: boolean;
      title?: string;
      collection_id?: number | null;
      tags?: string;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("bookmark id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM bookmarks WHERE id = ?").get(id)) {
      return notFound("bookmark not found");
    }

    if (body.starred !== undefined) {
      d.prepare("UPDATE bookmarks SET starred = ? WHERE id = ?").run(
        body.starred ? 1 : 0,
        id
      );
    }
    if (body.read_later !== undefined) {
      d.prepare("UPDATE bookmarks SET read_later = ? WHERE id = ?").run(
        body.read_later ? 1 : 0,
        id
      );
    }
    if (body.archived !== undefined) {
      d.prepare("UPDATE bookmarks SET archived = ? WHERE id = ?").run(
        body.archived ? 1 : 0,
        id
      );
    }
    if (body.title !== undefined) {
      const title = String(body.title).trim();
      if (!title) return badRequest("title cannot be empty");
      d.prepare("UPDATE bookmarks SET title = ? WHERE id = ?").run(
        title.slice(0, 300),
        id
      );
    }
    if (body.collection_id !== undefined) {
      if (body.collection_id === null) {
        d.prepare("UPDATE bookmarks SET collection_id = NULL WHERE id = ?").run(id);
      } else {
        const n = Number(body.collection_id);
        if (!Number.isInteger(n)) return badRequest("bad collection_id");
        if (!d.prepare("SELECT id FROM collections WHERE id = ?").get(n)) {
          return badRequest("that collection does not exist");
        }
        d.prepare("UPDATE bookmarks SET collection_id = ? WHERE id = ?").run(n, id);
      }
    }
    if (body.tags !== undefined) {
      const names = parseTags(String(body.tags));
      d.prepare("DELETE FROM bookmark_tags WHERE bookmark_id = ?").run(id);
      for (const name of names) {
        d.prepare("INSERT OR IGNORE INTO tags (name) VALUES (?)").run(name);
        const tag = d.prepare("SELECT id FROM tags WHERE name = ?").get(name) as {
          id: number;
        };
        d.prepare(
          "INSERT OR IGNORE INTO bookmark_tags (bookmark_id, tag_id) VALUES (?, ?)"
        ).run(id, tag.id);
      }
    }

    const bookmark = d.prepare("SELECT * FROM bookmarks WHERE id = ?").get(id) as {
      id: number;
    };
    return NextResponse.json({
      bookmark: { ...bookmark, tags: tagsForBookmarks([id]).get(id) ?? [] },
    });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("bookmark id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM bookmarks WHERE id = ?").get(id)) {
      return notFound("bookmark not found");
    }

    d.prepare("DELETE FROM bookmark_tags WHERE bookmark_id = ?").run(id);
    d.prepare("DELETE FROM bookmarks WHERE id = ?").run(id);

    // Remove tags that no longer have any bookmarks, so the tag list does not fill
    // with names nobody can find anything under.
    d.prepare(
      "DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM bookmark_tags)"
    ).run();

    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
