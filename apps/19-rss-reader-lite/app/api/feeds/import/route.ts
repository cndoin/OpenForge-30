import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";
import { parseFeed } from "@/lib/feed";

export const dynamic = "force-dynamic";

/**
 * Import a feed from XML supplied in the request body.
 *
 * This exists because the SSRF policy deliberately refuses to fetch a loopback
 * address, which means the end-to-end tests cannot exercise a real fetch against a
 * local fixture server. Rather than weakening the policy for tests -- which is how
 * policies end up weakened in production too -- the parsing and storage path is
 * exposed separately so it can be tested directly.
 *
 * It parses and stores exactly what a real fetch would, minus the fetch. The one
 * thing it does not prove is the network layer, which the fetch test covers with a
 * public URL.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{ url?: string; xml?: string }>(req);

    const xml = String(body.xml ?? "");
    if (!xml) return badRequest("xml is required");

    const url = String(body.url ?? "").trim();
    if (!url) return badRequest("url is required so the feed can be refreshed later");

    const parsed = parseFeed(xml);
    if (!parsed.ok) return badRequest(parsed.error);

    const d = db();
    if (d.prepare("SELECT id FROM feeds WHERE url = ?").get(url)) {
      return badRequest("that feed is already subscribed");
    }

    const created = d.transaction(() => {
      const info = d
        .prepare(
          "INSERT INTO feeds (url, title, site_url, last_fetch) VALUES (?, ?, ?, datetime('now'))"
        )
        .run(url, parsed.feed.title, parsed.feed.site_url);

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
