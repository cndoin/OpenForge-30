import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const blockId = Number(id);
    if (!Number.isInteger(blockId)) return badRequest("bad block id");

    const body = await readJson<{
      content?: string;
      type?: string;
      checked?: boolean;
    }>(req);

    const d = db();
    const existing = d
      .prepare("SELECT * FROM blocks WHERE id = ?")
      .get(blockId) as { id: number; page_id: number; type: string } | undefined;
    if (!existing) return notFound("block not found");

    if (body.content !== undefined) {
      d.prepare("UPDATE blocks SET content = ? WHERE id = ?").run(
        String(body.content),
        blockId
      );
    }
    if (body.type !== undefined) {
      d.prepare("UPDATE blocks SET type = ? WHERE id = ?").run(
        String(body.type),
        blockId
      );
    }
    if (body.checked !== undefined) {
      // only a todo has a meaningful checked state; setting it elsewhere is a
      // client bug, not something to silently store
      if (existing.type !== "todo") {
        return badRequest("only todo blocks can be checked");
      }
      d.prepare("UPDATE blocks SET checked = ? WHERE id = ?").run(
        body.checked ? 1 : 0,
        blockId
      );
    }

    d.prepare("UPDATE pages SET updated_at = datetime('now') WHERE id = ?").run(
      existing.page_id
    );

    const block = d.prepare("SELECT * FROM blocks WHERE id = ?").get(blockId);
    return NextResponse.json({ block });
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
    const blockId = Number(id);
    if (!Number.isInteger(blockId)) return badRequest("bad block id");

    const d = db();
    const existing = d
      .prepare("SELECT page_id FROM blocks WHERE id = ?")
      .get(blockId) as { page_id: number } | undefined;
    if (!existing) return notFound("block not found");

    // Never leave a page with zero blocks: the editor would have nothing to put
    // the cursor in, and every caller would need an empty-state branch.
    const count = d
      .prepare("SELECT COUNT(*) AS c FROM blocks WHERE page_id = ?")
      .get(existing.page_id) as { c: number };

    if (count.c <= 1) {
      d.prepare("UPDATE blocks SET content = '', checked = 0 WHERE id = ?").run(
        blockId
      );
      const block = d.prepare("SELECT * FROM blocks WHERE id = ?").get(blockId);
      return NextResponse.json({ block, cleared: true });
    }

    d.prepare("DELETE FROM blocks WHERE id = ?").run(blockId);
    d.prepare("UPDATE pages SET updated_at = datetime('now') WHERE id = ?").run(
      existing.page_id
    );
    return NextResponse.json({ deleted: blockId });
  } catch (err) {
    return handle(err);
  }
}
