import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { handle, notFound } from "@/lib/api";
import { parseBody, type PublicEntry } from "@/lib/changelog";

export const dynamic = "force-dynamic";

const CORS = {
  // A widget lives on somebody else's origin, so the public read must be fetchable from
  // there. Writes stay same-origin: only this endpoint carries CORS headers.
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "public, max-age=60",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

/**
 * The public changelog JSON that the embed widget fetches.
 *
 * THE FILTER IS A POSITIVE ALLOW-LIST. Writing `status != 'archived'`, or forgetting the
 * filter entirely, publishes an unfinished announcement to a customer's homepage. Only
 * `status = 'published'` rows are ever returned, and there is a test that inserts a draft
 * and asserts its title is absent from this response.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const d = db();

    const feed = d
      .prepare("SELECT * FROM feeds WHERE slug = ?")
      .get(slug) as
      | { id: number; name: string; slug: string; description: string; accent: string }
      | undefined;

    if (!feed) {
      return NextResponse.json({ error: "changelog not found" }, { status: 404, headers: CORS });
    }

    const rows = d
      .prepare(
        `SELECT id, title, body, kind, published_at, reactions_json
         FROM (
           SELECT e.id, e.title, e.body, e.kind, e.published_at,
             (SELECT json_group_array(json_object('emoji', r.emoji, 'count', r.count))
              FROM reactions r WHERE r.entry_id = e.id) AS reactions_json
           FROM entries e
           WHERE e.feed_id = ? AND e.status = 'published'
         )
         ORDER BY published_at DESC, id DESC
         LIMIT 100`
      )
      .all(feed.id) as {
      id: number;
      title: string;
      body: string;
      kind: string;
      published_at: string | null;
      reactions_json: string | null;
    }[];

    const entries: PublicEntry[] = rows.map((row) => {
      let reactions: { emoji: string; count: number }[] = [];
      try {
        const parsed = JSON.parse(row.reactions_json ?? "[]");
        if (Array.isArray(parsed)) {
          reactions = parsed.filter(
            (r): r is { emoji: string; count: number } =>
              r && typeof r.emoji === "string" && typeof r.count === "number"
          );
        }
      } catch {
        // a malformed reaction blob must not break the whole feed
        reactions = [];
      }

      return {
        id: row.id,
        title: row.title,
        body: row.body,
        kind: row.kind,
        published_at: row.published_at,
        // The body is delivered as STRUCTURED BLOCKS, not HTML. The widget renders them
        // as text nodes, so no markup an author writes can execute on a customer's page.
        blocks: parseBody(row.body),
        reactions,
      };
    });

    return NextResponse.json(
      {
        feed: {
          name: feed.name,
          slug: feed.slug,
          description: feed.description,
          accent: feed.accent,
        },
        entries,
      },
      { headers: CORS }
    );
  } catch (err) {
    return handle(err);
  }
}
