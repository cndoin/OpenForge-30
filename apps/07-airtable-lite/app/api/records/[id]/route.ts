import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { coerceCell, type Column } from "@/lib/schema";

export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const recordId = Number(id);
    if (!Number.isInteger(recordId)) return badRequest("bad record id");

    const body = await readJson<{ data?: Record<string, unknown>; position?: number }>(
      req
    );

    const d = db();
    const record = d
      .prepare("SELECT * FROM records WHERE id = ?")
      .get(recordId) as
      | { id: number; table_id: number; data: string; position: number }
      | undefined;
    if (!record) return notFound("record not found");

    const table = d
      .prepare("SELECT columns FROM tables_meta WHERE id = ?")
      .get(record.table_id) as { columns: string };
    const columns = JSON.parse(table.columns) as Column[];
    const byId = new Map(columns.map((c) => [c.id, c]));

    if (body.data !== undefined) {
      if (typeof body.data !== "object" || body.data === null) {
        return badRequest("data must be an object");
      }

      // Merge rather than replace: the UI edits one cell at a time, and sending a
      // whole row would let a stale tab overwrite fields it never touched.
      const merged = JSON.parse(record.data) as Record<string, unknown>;

      for (const [key, value] of Object.entries(body.data)) {
        const col = byId.get(key);
        if (!col) return badRequest(`unknown column: ${key}`);
        const cell = coerceCell(col, value);
        if (!cell.ok) return badRequest(cell.error);

        // An empty value removes the key rather than storing "". Otherwise every
        // row accumulates a full set of empty keys and the JSON grows without
        // carrying any information.
        if (cell.value === "") delete merged[key];
        else merged[key] = cell.value;
      }

      d.prepare("UPDATE records SET data = ? WHERE id = ?").run(
        JSON.stringify(merged),
        recordId
      );
    }

    if (body.position !== undefined) {
      const p = Number(body.position);
      if (!Number.isFinite(p)) return badRequest("position must be a number");
      d.prepare("UPDATE records SET position = ? WHERE id = ?").run(
        Math.round(p),
        recordId
      );
    }

    d.prepare("UPDATE records SET updated_at = datetime('now') WHERE id = ?").run(
      recordId
    );

    const updated = d
      .prepare("SELECT * FROM records WHERE id = ?")
      .get(recordId) as { data: string };
    return NextResponse.json({
      record: { ...updated, data: JSON.parse(updated.data) },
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
    const recordId = Number(id);
    if (!Number.isInteger(recordId)) return badRequest("bad record id");

    const d = db();
    const record = d.prepare("SELECT id FROM records WHERE id = ?").get(recordId);
    if (!record) return notFound("record not found");

    d.prepare("DELETE FROM records WHERE id = ?").run(recordId);
    return NextResponse.json({ deleted: recordId });
  } catch (err) {
    return handle(err);
  }
}
