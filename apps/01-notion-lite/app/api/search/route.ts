import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { handle } from "@/lib/api";

export const dynamic = "force-dynamic";

interface Hit {
  page_id: number;
  page_title: string;
  block_id: number | null;
  block_type: string | null;
  excerpt: string;
  matched_in: "title" | "content";
}

/**
 * Full-text search without a full-text index.
 *
 * LIKE '%term%' cannot use an index and will not scale, and the honest thing is
 * to say so rather than hide it. It is the right choice here because the dataset
 * is one person's notes, the alternative (FTS5) is a virtual table that has to be
 * kept in sync on every block edit, and getting that wrong produces stale
 * results -- a worse bug than being slow at 10k blocks.
 *
 * The snippet is centred on the match rather than taken from the start, because
 * a result whose excerpt does not contain the term looks like a false positive.
 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const q = (url.searchParams.get("q") ?? "").trim();
    if (q.length < 1) return NextResponse.json({ hits: [], query: q });
    if (q.length > 200) {
      return NextResponse.json(
        { error: "query too long" },
        { status: 400 }
      );
    }

    const d = db();
    const like = `%${q.replace(/[%_]/g, (m) => "\\" + m)}%`;

    const titleHits = d
      .prepare(
        `SELECT id AS page_id, title AS page_title
         FROM pages WHERE title LIKE ? ESCAPE '\\'
         ORDER BY updated_at DESC LIMIT 30`
      )
      .all(like) as { page_id: number; page_title: string }[];

    const contentHits = d
      .prepare(
        `SELECT b.id AS block_id, b.page_id, b.type AS block_type,
                p.title AS page_title, b.content
         FROM blocks b JOIN pages p ON p.id = b.page_id
         WHERE b.content LIKE ? ESCAPE '\\'
         ORDER BY p.updated_at DESC LIMIT 60`
      )
      .all(like) as {
      block_id: number;
      page_id: number;
      block_type: string;
      page_title: string;
      content: string;
    }[];

    const hits: Hit[] = [];

    for (const h of titleHits) {
      hits.push({
        page_id: h.page_id,
        page_title: h.page_title,
        block_id: null,
        block_type: null,
        excerpt: h.page_title,
        matched_in: "title",
      });
    }

    const seenBlocks = new Set<number>();
    for (const h of contentHits) {
      if (seenBlocks.has(h.block_id)) continue;
      seenBlocks.add(h.block_id);
      hits.push({
        page_id: h.page_id,
        page_title: h.page_title,
        block_id: h.block_id,
        block_type: h.block_type,
        excerpt: snippet(h.content, q),
        matched_in: "content",
      });
    }

    return NextResponse.json({ hits, query: q, count: hits.length });
  } catch (err) {
    return handle(err);
  }
}

function snippet(text: string, term: string, radius = 48): string {
  const lower = text.toLowerCase();
  const idx = lower.indexOf(term.toLowerCase());
  if (idx < 0) return text.slice(0, radius * 2);
  const start = Math.max(0, idx - radius);
  const end = Math.min(text.length, idx + term.length + radius);
  return (
    (start > 0 ? "..." : "") +
    text.slice(start, end).replace(/\s+/g, " ").trim() +
    (end < text.length ? "..." : "")
  );
}
