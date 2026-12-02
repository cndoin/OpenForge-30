import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

const ELEMENT_TYPES = new Set([
  "rectangle",
  "ellipse",
  "diamond",
  "arrow",
  "line",
  "text",
  "freedraw",
]);

const MAX_ELEMENTS = 2000;
const MAX_DATA_BYTES = 2 * 1024 * 1024;

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const boardId = Number(id);
    if (!Number.isInteger(boardId)) return badRequest("bad board id");

    const board = db()
      .prepare("SELECT * FROM boards WHERE id = ?")
      .get(boardId) as { id: number; data: string } | undefined;
    if (!board) return notFound("board not found");

    // Parse before returning: a row written by an older version, or by hand,
    // must not hand the client invalid JSON and leave it to fail silently.
    let data: unknown;
    try {
      data = JSON.parse(board.data);
    } catch {
      return NextResponse.json(
        { error: "stored drawing is not valid JSON" },
        { status: 500 }
      );
    }

    return NextResponse.json({ board: { ...board, data } });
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
    const boardId = Number(id);
    if (!Number.isInteger(boardId)) return badRequest("bad board id");

    const body = await readJson<{ name?: string; data?: unknown }>(req);

    const d = db();
    const existing = d.prepare("SELECT id FROM boards WHERE id = ?").get(boardId);
    if (!existing) return notFound("board not found");

    if (body.name !== undefined) {
      const n = String(body.name).trim();
      if (!n) return badRequest("name cannot be empty");
      if (n.length > 120) return badRequest("name too long");
      d.prepare("UPDATE boards SET name = ? WHERE id = ?").run(n, boardId);
    }

    if (body.data !== undefined) {
      if (!Array.isArray(body.data)) return badRequest("data must be an array");
      if (body.data.length > MAX_ELEMENTS) {
        return badRequest(`too many elements (max ${MAX_ELEMENTS})`);
      }

      const seen = new Set<string>();
      for (let i = 0; i < body.data.length; i++) {
        const el = body.data[i] as Record<string, unknown> | null;
        if (!el || typeof el !== "object") {
          return badRequest(`element ${i} is not an object`);
        }
        const elId = el.id;
        if (typeof elId !== "string" || !elId) {
          return badRequest(`element ${i} has no id`);
        }
        if (seen.has(elId)) return badRequest(`duplicate element id: ${elId}`);
        seen.add(elId);
        if (typeof el.type !== "string" || !ELEMENT_TYPES.has(el.type)) {
          return badRequest(`element ${i} has unknown type ${String(el.type)}`);
        }
      }

      const json = JSON.stringify(body.data);
      if (Buffer.byteLength(json, "utf8") > MAX_DATA_BYTES) {
        return badRequest("drawing is too large (max 2 MB)");
      }
      d.prepare("UPDATE boards SET data = ? WHERE id = ?").run(json, boardId);
    }

    d.prepare("UPDATE boards SET updated_at = datetime('now') WHERE id = ?").run(
      boardId
    );

    const board = d.prepare("SELECT * FROM boards WHERE id = ?").get(boardId) as {
      data: string;
    };
    return NextResponse.json({
      board: { ...board, data: JSON.parse(board.data) },
    });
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
    const boardId = Number(id);
    if (!Number.isInteger(boardId)) return badRequest("bad board id");

    const d = db();
    const existing = d.prepare("SELECT id FROM boards WHERE id = ?").get(boardId);
    if (!existing) return notFound("board not found");

    d.prepare("DELETE FROM boards WHERE id = ?").run(boardId);
    return NextResponse.json({ deleted: boardId });
  } catch (err) {
    return handle(err);
  }
}
