import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import type { PageRow } from "../route";

export const dynamic = "force-dynamic";

interface BlockRow {
  id: number;
  page_id: number;
  type: string;
  content: string;
  checked: number;
  position: number;
}

/**
 * Recursively gather a page's descendants.
 *
 * Done in one query per level rather than a recursive CTE so that it works the
 * same on any SQLite build, and so a corrupted parent link cannot make the query
 * spin forever: the visited set breaks cycles, which a naive recursive walk does
 * not. A cycle is easy to create through the parent selector and would otherwise
 * hang the delete path.
 */
function descendantIds(rootId: number): number[] {
  const d = db();
  const out: number[] = [];
  const seen = new Set<number>([rootId]);
  let frontier = [rootId];

  while (frontier.length) {
    const placeholders = frontier.map(() => "?").join(",");
    const kids = d
      .prepare(`SELECT id FROM pages WHERE parent_id IN (${placeholders})`)
      .all(...frontier) as { id: number }[];
    frontier = [];
    for (const k of kids) {
      if (seen.has(k.id)) continue;
      seen.add(k.id);
      out.push(k.id);
      frontier.push(k.id);
    }
  }
  return out;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const pageId = Number(id);
    if (!Number.isInteger(pageId)) return badRequest("bad page id");

    const d = db();
    const page = d
      .prepare("SELECT * FROM pages WHERE id = ?")
      .get(pageId) as PageRow | undefined;
    if (!page) return notFound("page not found");

    const blocks = d
      .prepare(
        "SELECT * FROM blocks WHERE page_id = ? ORDER BY position ASC, id ASC"
      )
      .all(pageId) as BlockRow[];

    const children = d
      .prepare(
        "SELECT * FROM pages WHERE parent_id = ? ORDER BY position ASC, id ASC"
      )
      .all(pageId) as PageRow[];

    const breadcrumbs: PageRow[] = [];
    let cursor: PageRow | undefined = page;
    const guard = new Set<number>();
    while (cursor && !guard.has(cursor.id)) {
      guard.add(cursor.id);
      breadcrumbs.unshift(cursor);
      cursor = cursor.parent_id
        ? (d.prepare("SELECT * FROM pages WHERE id = ?").get(cursor.parent_id) as
            | PageRow
            | undefined)
        : undefined;
    }

    return NextResponse.json({ page, blocks, children, breadcrumbs });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const pageId = Number(id);
    if (!Number.isInteger(pageId)) return badRequest("bad page id");

    const body = await readJson<{
      title?: string;
      icon?: string;
      parent_id?: number | null;
    }>(req);

    const d = db();
    const existing = d.prepare("SELECT * FROM pages WHERE id = ?").get(pageId) as
      | PageRow
      | undefined;
    if (!existing) return notFound("page not found");

    if (body.title !== undefined) {
      const t = String(body.title).trim();
      if (!t) return badRequest("title cannot be empty");
      if (t.length > 200) return badRequest("title too long (max 200)");
      d.prepare("UPDATE pages SET title = ? WHERE id = ?").run(t, pageId);
    }

    if (body.icon !== undefined) {
      d.prepare("UPDATE pages SET icon = ? WHERE id = ?").run(
        String(body.icon).slice(0, 8),
        pageId
      );
    }

    if (body.parent_id !== undefined) {
      const newParent =
        body.parent_id === null ? null : Number(body.parent_id);
      if (newParent === pageId) return badRequest("a page cannot be its own parent");
      if (newParent !== null) {
        // moving a page under its own descendant would detach the subtree
        if (descendantIds(pageId).includes(newParent)) {
          return badRequest("cannot move a page under one of its own children");
        }
        const p = d.prepare("SELECT id FROM pages WHERE id = ?").get(newParent);
        if (!p) return badRequest("parent page does not exist");
      }
      d.prepare("UPDATE pages SET parent_id = ? WHERE id = ?").run(
        newParent,
        pageId
      );
    }

    d.prepare(
      "UPDATE pages SET updated_at = datetime('now') WHERE id = ?"
    ).run(pageId);

    const page = d.prepare("SELECT * FROM pages WHERE id = ?").get(pageId);
    return NextResponse.json({ page });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const pageId = Number(id);
    if (!Number.isInteger(pageId)) return badRequest("bad page id");

    const d = db();
    const page = d.prepare("SELECT id FROM pages WHERE id = ?").get(pageId);
    if (!page) return notFound("page not found");

    // Delete the whole subtree. ON DELETE CASCADE would do this in one statement
    // if foreign keys were enforced everywhere, but a stale database created
    // before the pragma was set would leave orphans, so the ids are explicit.
    const ids = [pageId, ...descendantIds(pageId)];
    const placeholders = ids.map(() => "?").join(",");
    d.prepare(`DELETE FROM blocks WHERE page_id IN (${placeholders})`).run(...ids);
    d.prepare(`DELETE FROM pages WHERE id IN (${placeholders})`).run(...ids);

    return NextResponse.json({ deleted: ids.length });
  } catch (err) {
    return handle(err);
  }
}
