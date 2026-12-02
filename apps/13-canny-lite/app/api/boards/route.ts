import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const boards = db()
      .prepare(
        `SELECT b.*,
                (SELECT COUNT(*) FROM posts p WHERE p.board_id = b.id) AS post_count
         FROM boards b ORDER BY b.id ASC`
      )
      .all();
    return NextResponse.json({ boards });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ slug?: string; name?: string; description?: string }>(
      req
    );

    const slug = String(body.slug ?? "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(slug)) {
      return badRequest(
        "slug must be 3-50 characters of lowercase letters, numbers and dashes"
      );
    }

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("board name is required");
    if (name.length > 120) return badRequest("board name too long");

    const d = db();
    if (d.prepare("SELECT id FROM boards WHERE slug = ?").get(slug)) {
      return badRequest("that slug is already taken");
    }

    const info = d
      .prepare("INSERT INTO boards (slug, name, description) VALUES (?, ?, ?)")
      .run(slug, name, String(body.description ?? "").slice(0, 1000));

    const board = d.prepare("SELECT * FROM boards WHERE id = ?").get(
      info.lastInsertRowid
    );
    return NextResponse.json({ board }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
