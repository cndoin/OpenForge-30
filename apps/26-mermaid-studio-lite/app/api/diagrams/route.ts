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
      const diagram = d.prepare("SELECT * FROM diagrams WHERE id = ?").get(id);
      if (!diagram) return notFound("diagram not found");
      return NextResponse.json({ diagram });
    }

    const diagrams = d
      .prepare(
        "SELECT id, name, updated_at, LENGTH(source) AS size FROM diagrams ORDER BY updated_at DESC LIMIT 50"
      )
      .all();

    return NextResponse.json({ diagrams });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string; source?: string }>(req);

    const name = String(body.name ?? "").trim() || "Untitled diagram";
    if (name.length > 120) return badRequest("name too long");

    const source = String(body.source ?? "");
    if (!source.trim()) return badRequest("there is nothing to save");

    const d = db();
    const info = d
      .prepare("INSERT INTO diagrams (name, source) VALUES (?, ?)")
      .run(name, source);

    const diagram = d
      .prepare("SELECT * FROM diagrams WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ diagram }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{ id?: number; name?: string; source?: string }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("diagram id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM diagrams WHERE id = ?").get(id)) {
      return notFound("diagram not found");
    }

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return badRequest("name cannot be empty");
      d.prepare("UPDATE diagrams SET name = ? WHERE id = ?").run(name.slice(0, 120), id);
    }
    if (body.source !== undefined) {
      d.prepare("UPDATE diagrams SET source = ? WHERE id = ?").run(
        String(body.source),
        id
      );
    }

    d.prepare("UPDATE diagrams SET updated_at = datetime('now') WHERE id = ?").run(id);

    const diagram = d.prepare("SELECT * FROM diagrams WHERE id = ?").get(id);
    return NextResponse.json({ diagram });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("diagram id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM diagrams WHERE id = ?").get(id)) {
      return notFound("diagram not found");
    }

    d.prepare("DELETE FROM diagrams WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
