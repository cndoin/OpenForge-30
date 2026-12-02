import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const boardId = Number(id);
    if (!Number.isInteger(boardId)) return badRequest("bad board id");

    const d = db();
    if (!d.prepare("SELECT id FROM boards WHERE id = ?").get(boardId)) {
      return notFound("board not found");
    }

    // SQLite foreign keys are not enforced unless PRAGMA foreign_keys is on, and
    // the cascade declared in the schema is therefore not something to rely on.
    // Deleting the children explicitly is the version that is true regardless of
    // how the connection was configured.
    const posts = d
      .prepare("SELECT id FROM posts WHERE board_id = ?")
      .all(boardId) as { id: number }[];

    for (const p of posts) {
      d.prepare("DELETE FROM votes WHERE post_id = ?").run(p.id);
      d.prepare("DELETE FROM comments WHERE post_id = ?").run(p.id);
    }
    d.prepare("DELETE FROM posts WHERE board_id = ?").run(boardId);
    d.prepare("DELETE FROM boards WHERE id = ?").run(boardId);

    return NextResponse.json({ deleted: boardId, posts: posts.length });
  } catch (err) {
    return handle(err);
  }
}
