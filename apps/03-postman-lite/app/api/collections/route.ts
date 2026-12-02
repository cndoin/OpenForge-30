import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const d = db();
    const collections = d
      .prepare("SELECT * FROM collections ORDER BY id ASC")
      .all() as { id: number }[];
    const requests = d
      .prepare("SELECT * FROM requests ORDER BY position ASC, id ASC")
      .all();
    return NextResponse.json({ collections, requests });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string; description?: string }>(req);
    const name = (body.name ?? "").trim();
    if (!name) return badRequest("collection name is required");
    if (name.length > 120) return badRequest("name too long");

    const d = db();
    const info = d
      .prepare("INSERT INTO collections (name, description) VALUES (?, ?)")
      .run(name, String(body.description ?? ""));

    const collection = d
      .prepare("SELECT * FROM collections WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ collection }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
