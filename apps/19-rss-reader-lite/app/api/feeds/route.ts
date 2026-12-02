import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  FETCH_TIMEOUT_MS,
  MAX_FEED_BYTES,
  parseFeed,
  validateFeedUrl,
} from "@/lib/feed";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const d = db();
    const feeds = d
      .prepare(
        `SELECT f.*,
                (SELECT COUNT(*) FROM items i WHERE i.feed_id = f.id) AS item_count,
                (SELECT COUNT(*) FROM items i WHERE i.feed_id = f.id AND i.read = 0) AS unread_count
         FROM feeds f ORDER BY f.id ASC`
      )
      .all();
    return NextResponse.json({ feeds });
  } catch (err) {
    return handle(err);
  }
}

/**
 * Add a feed and fetch it once.
 *
 * The URL is validated before any request is made, and the fetch uses a timeout and
 * a byte cap. A feed endpoint that never responds, or responds with a gigabyte,
 * must not be able to hang or exhaust this process.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{ url?: string; allow_private?: boolean }>(req);

    const allowPrivate =
      body.allow_private === true && process.env.ALLOW_PRIVATE_FEEDS === "1";

    const check = validateFeedUrl(String(body.url ?? ""), allowPrivate);
    if (!check.ok) return badRequest(check.error!);

    const d = db();
    const existing = d
      .prepare("SELECT id FROM feeds WHERE url = ?")
      .get(check.url!);
    if (existing) return badRequest("that feed is already subscribed");

    let xml: string;
    try {
      const res = await fetch(check.url!, {
        // A redirect to 127.0.0.1 would bypass the host check entirely, so redirects
        // are not followed: a feed URL that redirects is reported, not chased.
        redirect: "error",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          // some servers refuse requests without a user agent
          "user-agent": "OpenForge-RSS/1.0 (+https://github.com/cndoin/OpenForge-30)",
          accept:
            "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
        },
      });

      if (!res.ok) {
        return badRequest(`the feed returned HTTP ${res.status}`);
      }

      const length = Number(res.headers.get("content-length") ?? 0);
      if (length > MAX_FEED_BYTES) {
        return badRequest("the feed is larger than the 2 MB limit");
      }

      const buffer = await res.arrayBuffer();
      if (buffer.byteLength > MAX_FEED_BYTES) {
        return badRequest("the feed is larger than the 2 MB limit");
      }

      xml = new TextDecoder("utf-8").decode(buffer);
    } catch (err) {
      const message =
        err instanceof Error && err.name === "TimeoutError"
          ? "the feed did not respond in time"
          : "could not reach that feed";
      return badRequest(message);
    }

    const parsed = parseFeed(xml);
    if (!parsed.ok) return badRequest(parsed.error);

    const created = d.transaction(() => {
      const info = d
        .prepare(
          "INSERT INTO feeds (url, title, site_url, last_fetch) VALUES (?, ?, ?, datetime('now'))"
        )
        .run(check.url!, parsed.feed.title, parsed.feed.site_url);

      const feedId = Number(info.lastInsertRowid);

      const insert = d.prepare(
        `INSERT OR IGNORE INTO items (feed_id, guid, title, link, summary, published_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );

      for (const item of parsed.feed.items) {
        insert.run(
          feedId,
          item.guid,
          item.title,
          item.link,
          item.summary,
          item.published_at
        );
      }

      return feedId;
    });

    const id = created();
    const feed = d.prepare("SELECT * FROM feeds WHERE id = ?").get(id);
    const count = d
      .prepare("SELECT COUNT(*) AS n FROM items WHERE feed_id = ?")
      .get(id) as { n: number };

    return NextResponse.json({ feed, items: count.n }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("feed id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM feeds WHERE id = ?").get(id)) {
      return notFound("feed not found");
    }

    d.prepare("DELETE FROM items WHERE feed_id = ?").run(id);
    d.prepare("DELETE FROM feeds WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}

/** Refetch every feed. Errors are recorded per feed instead of aborting the batch. */
export async function PATCH() {
  try {
    const d = db();
    const feeds = d.prepare("SELECT * FROM feeds").all() as {
      id: number;
      url: string;
    }[];

    const results: { id: number; added: number; error: string | null }[] = [];

    for (const feed of feeds) {
      try {
        const res = await fetch(feed.url, {
          redirect: "error",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          headers: {
            "user-agent": "OpenForge-RSS/1.0 (+https://github.com/cndoin/OpenForge-30)",
            accept:
              "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
          },
        });

        if (!res.ok) {
          d.prepare("UPDATE feeds SET last_error = ?, last_fetch = datetime('now') WHERE id = ?").run(
            `HTTP ${res.status}`,
            feed.id
          );
          results.push({ id: feed.id, added: 0, error: `HTTP ${res.status}` });
          continue;
        }

        const buffer = await res.arrayBuffer();
        if (buffer.byteLength > MAX_FEED_BYTES) {
          d.prepare("UPDATE feeds SET last_error = ? WHERE id = ?").run(
            "feed too large",
            feed.id
          );
          results.push({ id: feed.id, added: 0, error: "too large" });
          continue;
        }

        const parsed = parseFeed(new TextDecoder("utf-8").decode(buffer));
        if (!parsed.ok) {
          d.prepare("UPDATE feeds SET last_error = ? WHERE id = ?").run(
            parsed.error,
            feed.id
          );
          results.push({ id: feed.id, added: 0, error: parsed.error });
          continue;
        }

        const insert = d.prepare(
          `INSERT OR IGNORE INTO items (feed_id, guid, title, link, summary, published_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        );

        let added = 0;
        for (const item of parsed.feed.items) {
          const info = insert.run(
            feed.id,
            item.guid,
            item.title,
            item.link,
            item.summary,
            item.published_at
          );
          added += info.changes;
        }

        d.prepare(
          "UPDATE feeds SET last_error = '', last_fetch = datetime('now'), title = CASE WHEN title = '' THEN ? ELSE title END WHERE id = ?"
        ).run(parsed.feed.title, feed.id);

        results.push({ id: feed.id, added, error: null });
      } catch {
        d.prepare("UPDATE feeds SET last_error = ? WHERE id = ?").run(
          "could not reach the feed",
          feed.id
        );
        results.push({ id: feed.id, added: 0, error: "unreachable" });
      }
    }

    return NextResponse.json({ refreshed: results });
  } catch (err) {
    return handle(err);
  }
}
