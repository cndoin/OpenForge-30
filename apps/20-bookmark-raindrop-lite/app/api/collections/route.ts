import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string; color?: string }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a collection name is required");
    if (name.length > 120) return badRequest("collection name too long");

    const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color))
      ? String(body.color)
      : "#3b82f6";

    const d = db();
    if (d.prepare("SELECT id FROM collections WHERE name = ?").get(name)) {
      return badRequest("a collection with that name already exists");
    }

    const max = d
      .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM collections")
      .get() as { m: number };

    const info = d
      .prepare("INSERT INTO collections (name, color, position) VALUES (?, ?, ?)")
      .run(name, color, max.m + 1);

    const collection = d
      .prepare("SELECT * FROM collections WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ collection }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("collection id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM collections WHERE id = ?").get(id)) {
      return notFound("collection not found");
    }

    // Deleting a collection must NOT delete the bookmarks in it. The schema uses
    // ON DELETE SET NULL, and SQLite only enforces that with PRAGMA foreign_keys on,
    // so the detach is done explicitly rather than trusted.
    d.prepare("UPDATE bookmarks SET collection_id = NULL WHERE collection_id = ?").run(id);
    d.prepare("DELETE FROM collections WHERE id = ?").run(id);

    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
