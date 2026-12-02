import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { slugify, uniqueSlug } from "@/lib/wiki";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a collection name is required");
    if (name.length > 120) return badRequest("collection name too long");

    const d = db();
    if (d.prepare("SELECT id FROM collections WHERE name = ?").get(name)) {
      return badRequest("a collection with that name already exists");
    }

    const taken = new Set(
      (
        d.prepare("SELECT slug FROM collections").all() as { slug: string }[]
      ).map((r) => r.slug)
    );
    const slug = uniqueSlug(slugify(name), taken);

    const info = d
      .prepare("INSERT INTO collections (name, slug) VALUES (?, ?)")
      .run(name, slug);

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

    // Deleting a collection must not delete the pages in it: documents are promoted to
    // "no collection" rather than destroyed. The schema says ON DELETE SET NULL, but
    // SQLite only enforces that with PRAGMA foreign_keys on, so it is done explicitly.
    d.prepare("UPDATE documents SET collection_id = NULL WHERE collection_id = ?").run(id);
    d.prepare("DELETE FROM collections WHERE id = ?").run(id);

    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}