import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

const ALLOWED_TYPES = new Set([
  "paragraph",
  "heading1",
  "heading2",
  "heading3",
  "bulleted",
  "numbered",
  "todo",
  "quote",
  "code",
  "divider",
]);

interface BlockRow {
  id: number;
  page_id: number;
  type: string;
  content: string;
  checked: number;
  position: number;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const pageId = Number(id);
    if (!Number.isInteger(pageId)) return badRequest("bad page id");

    const blocks = db()
      .prepare(
        "SELECT * FROM blocks WHERE page_id = ? ORDER BY position ASC, id ASC"
      )
      .all(pageId) as BlockRow[];

    return NextResponse.json({ blocks });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const pageId = Number(id);
    if (!Number.isInteger(pageId)) return badRequest("bad page id");

    const body = await readJson<{
      type?: string;
      content?: string;
      after_block_id?: number;
    }>(req);

    const type = body.type ?? "paragraph";
    if (!ALLOWED_TYPES.has(type)) return badRequest(`unknown block type: ${type}`);

    const d = db();
    const page = d.prepare("SELECT id FROM pages WHERE id = ?").get(pageId);
    if (!page) return badRequest("page does not exist");

    // Insert after a given block by shifting everything below it, which keeps
    // positions dense and lets the editor rely on ORDER BY position alone.
    let position: number;
    if (body.after_block_id !== undefined) {
      const target = d
        .prepare("SELECT position FROM blocks WHERE id = ? AND page_id = ?")
        .get(body.after_block_id, pageId) as { position: number } | undefined;
      if (!target) return badRequest("after_block_id is not on this page");
      position = target.position + 1;
      d.prepare(
        "UPDATE blocks SET position = position + 1 WHERE page_id = ? AND position >= ?"
      ).run(pageId, position);
    } else {
      const max = d
        .prepare(
          "SELECT COALESCE(MAX(position), -1) AS m FROM blocks WHERE page_id = ?"
        )
        .get(pageId) as { m: number };
      position = max.m + 1;
    }

    const info = d
      .prepare(
        "INSERT INTO blocks (page_id, type, content, position) VALUES (?, ?, ?, ?)"
      )
      .run(pageId, type, String(body.content ?? ""), position);

    d.prepare("UPDATE pages SET updated_at = datetime('now') WHERE id = ?").run(
      pageId
    );

    const block = d
      .prepare("SELECT * FROM blocks WHERE id = ?")
      .get(info.lastInsertRowid);

    return NextResponse.json({ block }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
