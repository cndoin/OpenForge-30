import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const issueId = Number(id);
    if (!Number.isInteger(issueId)) return badRequest("bad issue id");

    const comments = db()
      .prepare(
        "SELECT * FROM comments WHERE issue_id = ? ORDER BY created_at ASC, id ASC"
      )
      .all(issueId);
    return NextResponse.json({ comments });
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
    const issueId = Number(id);
    if (!Number.isInteger(issueId)) return badRequest("bad issue id");

    const body = await readJson<{ body?: string; author?: string }>(req);
    const text = (body.body ?? "").trim();
    if (!text) return badRequest("comment body is required");
    if (text.length > 5000) return badRequest("comment too long (max 5000)");

    const d = db();
    const issue = d.prepare("SELECT id FROM issues WHERE id = ?").get(issueId);
    if (!issue) return notFound("issue not found");

    const info = d
      .prepare(
        "INSERT INTO comments (issue_id, author, body) VALUES (?, ?, ?)"
      )
      .run(issueId, String(body.author ?? "you"), text);

    d.prepare("UPDATE issues SET updated_at = datetime('now') WHERE id = ?").run(
      issueId
    );

    const comment = d
      .prepare("SELECT * FROM comments WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ comment }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
