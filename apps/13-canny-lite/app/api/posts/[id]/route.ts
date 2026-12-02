import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { validateStatus } from "@/lib/votes";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const postId = Number(id);
    if (!Number.isInteger(postId)) return badRequest("bad post id");

    const d = db();
    const post = d
      .prepare(
        `SELECT p.*, b.name AS board_name, b.slug AS board_slug
         FROM posts p JOIN boards b ON b.id = p.board_id WHERE p.id = ?`
      )
      .get(postId);
    if (!post) return notFound("post not found");

    const comments = d
      .prepare("SELECT * FROM comments WHERE post_id = ? ORDER BY id ASC")
      .all(postId);

    return NextResponse.json({ post, comments });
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
    const postId = Number(id);
    if (!Number.isInteger(postId)) return badRequest("bad post id");

    const body = await readJson<{ status?: string }>(req);

    const d = db();
    if (!d.prepare("SELECT id FROM posts WHERE id = ?").get(postId)) {
      return notFound("post not found");
    }

    if (body.status !== undefined) {
      const status = validateStatus(body.status);
      if (!status) return badRequest(`unknown status: ${body.status}`);
      d.prepare("UPDATE posts SET status = ? WHERE id = ?").run(status, postId);
    }

    const post = d.prepare("SELECT * FROM posts WHERE id = ?").get(postId);
    return NextResponse.json({ post });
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
    const postId = Number(id);
    if (!Number.isInteger(postId)) return badRequest("bad post id");

    const d = db();
    if (!d.prepare("SELECT id FROM posts WHERE id = ?").get(postId)) {
      return notFound("post not found");
    }

    d.prepare("DELETE FROM votes WHERE post_id = ?").run(postId);
    d.prepare("DELETE FROM comments WHERE post_id = ?").run(postId);
    d.prepare("DELETE FROM posts WHERE id = ?").run(postId);
    return NextResponse.json({ deleted: postId });
  } catch (err) {
    return handle(err);
  }
}
