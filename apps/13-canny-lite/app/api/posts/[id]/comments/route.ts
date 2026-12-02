import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const postId = Number(id);
    if (!Number.isInteger(postId)) return badRequest("bad post id");

    const body = await readJson<{ body?: string; author?: string }>(req);
    const text = String(body.body ?? "").trim();
    if (!text) return badRequest("a comment cannot be empty");
    if (text.length > 5000) return badRequest("comment too long");

    const d = db();
    if (!d.prepare("SELECT id FROM posts WHERE id = ?").get(postId)) {
      return notFound("post not found");
    }

    const info = d
      .prepare("INSERT INTO comments (post_id, author, body) VALUES (?, ?, ?)")
      .run(postId, String(body.author ?? "").trim().slice(0, 120) || "you", text);

    const comment = d
      .prepare("SELECT * FROM comments WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ comment }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
