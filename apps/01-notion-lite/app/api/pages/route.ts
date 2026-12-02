import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export interface PageRow {
  id: number;
  parent_id: number | null;
  title: string;
  icon: string;
  position: number;
  created_at: string;
  updated_at: string;
}

export async function GET() {
  try {
    const pages = db()
      .prepare("SELECT * FROM pages ORDER BY position ASC, id ASC")
      .all() as PageRow[];
    return NextResponse.json({ pages });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ title?: string; parent_id?: number | null }>(
      req
    );
    const title = (body.title ?? "Untitled").toString().trim() || "Untitled";
    const parentId =
      body.parent_id === null || body.parent_id === undefined
        ? null
        : Number(body.parent_id);

    const d = db();
    if (parentId !== null) {
      const parent = d.prepare("SELECT id FROM pages WHERE id = ?").get(parentId);
      if (!parent) return badRequest("parent page does not exist");
    }

    const maxPos = d
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS m FROM pages WHERE parent_id IS ?"
      )
      .get(parentId) as { m: number };

    const info = d
      .prepare(
        "INSERT INTO pages (parent_id, title, position) VALUES (?, ?, ?)"
      )
      .run(parentId, title, maxPos.m + 1);

    const page = d
      .prepare("SELECT * FROM pages WHERE id = ?")
      .get(info.lastInsertRowid) as PageRow;

    // A new page with no blocks is a dead end for the user, and it forces every
    // caller to special-case the empty editor. Create the one paragraph a person
    // would type into, and return it here.
    //
    // Returning the blocks is not a convenience: the client used to create the
    // page and then immediately GET it, and a fast typist could beat that
    // response. The stale title then overwrote what they had typed. If the
    // creation response already carries everything, there is no second fetch and
    // therefore no race.
    const blockInfo = d
      .prepare(
        "INSERT INTO blocks (page_id, type, content, position) VALUES (?, 'paragraph', '', 0)"
      )
      .run(page.id);

    const block = d
      .prepare("SELECT * FROM blocks WHERE id = ?")
      .get(blockInfo.lastInsertRowid);

    return NextResponse.json({ page, blocks: [block] }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
