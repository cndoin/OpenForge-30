import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const projects = db()
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM entries e WHERE e.project_id = p.id) AS entry_count
         FROM projects p ORDER BY p.archived ASC, p.name ASC`
      )
      .all();
    return NextResponse.json({ projects });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      name?: string;
      color?: string;
      rate_cents?: number;
    }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a project name is required");
    if (name.length > 120) return badRequest("project name too long");

    const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color))
      ? String(body.color)
      : "#3b82f6";

    const rate = Number(body.rate_cents ?? 0);
    if (!Number.isInteger(rate) || rate < 0) {
      return badRequest("rate_cents must be a whole number of cents");
    }

    const d = db();
    const info = d
      .prepare("INSERT INTO projects (name, color, rate_cents) VALUES (?, ?, ?)")
      .run(name, color, rate);

    const project = d.prepare("SELECT * FROM projects WHERE id = ?").get(
      info.lastInsertRowid
    );
    return NextResponse.json({ project }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      name?: string;
      archived?: boolean;
      rate_cents?: number;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("project id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM projects WHERE id = ?").get(id)) {
      return notFound("project not found");
    }

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return badRequest("name cannot be empty");
      d.prepare("UPDATE projects SET name = ? WHERE id = ?").run(name, id);
    }
    if (body.archived !== undefined) {
      d.prepare("UPDATE projects SET archived = ? WHERE id = ?").run(
        body.archived ? 1 : 0,
        id
      );
    }
    if (body.rate_cents !== undefined) {
      const rate = Number(body.rate_cents);
      if (!Number.isInteger(rate) || rate < 0) {
        return badRequest("rate_cents must be a whole number of cents");
      }
      d.prepare("UPDATE projects SET rate_cents = ? WHERE id = ?").run(rate, id);
    }

    const project = d.prepare("SELECT * FROM projects WHERE id = ?").get(id);
    return NextResponse.json({ project });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("project id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM projects WHERE id = ?").get(id)) {
      return notFound("project not found");
    }

    // Refuse to delete a project with a running timer, because the timer would be
    // deleted with it and the person would lose track of time they already worked.
    const running = d
      .prepare(
        "SELECT id FROM entries WHERE project_id = ? AND stopped_at IS NULL"
      )
      .get(id);
    if (running) {
      return badRequest("stop the running timer before deleting this project");
    }

    d.prepare("DELETE FROM entries WHERE project_id = ?").run(id);
    d.prepare("DELETE FROM projects WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
