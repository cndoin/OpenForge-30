import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    const d = db();

    if (Number.isInteger(id)) {
      const snippet = d.prepare("SELECT * FROM snippets WHERE id = ?").get(id);
      if (!snippet) return notFound("snippet not found");
      return NextResponse.json({ snippet });
    }

    const snippets = d
      .prepare("SELECT id, name, kind, updated_at, LENGTH(content) AS size FROM snippets ORDER BY updated_at DESC LIMIT 50")
      .all();

    const history = d
      .prepare("SELECT * FROM history ORDER BY id DESC LIMIT 20")
      .all();

    return NextResponse.json({ snippets, history });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string; kind?: string; content?: string }>(req);

    const name = String(body.name ?? "").trim() || "Untitled";
    if (name.length > 120) return badRequest("name too long");

    const kind = String(body.kind ?? "json");
    if (!["json", "yaml", "jwt", "csv"].includes(kind)) {
      return badRequest("kind must be json, yaml, jwt or csv");
    }

    const content = String(body.content ?? "");
    if (!content.trim()) return badRequest("there is nothing to save");

    const d = db();
    const info = d
      .prepare("INSERT INTO snippets (name, kind, content) VALUES (?, ?, ?)")
      .run(name, kind, content);

    const snippet = d
      .prepare("SELECT * FROM snippets WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ snippet }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("snippet id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM snippets WHERE id = ?").get(id)) {
      return notFound("snippet not found");
    }

    d.prepare("DELETE FROM snippets WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
