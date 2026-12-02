import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { validateRow, type Column } from "@/lib/schema";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const tableId = Number(id);
    if (!Number.isInteger(tableId)) return badRequest("bad table id");

    const url = new URL(req.url);
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();

    const d = db();
    const table = d
      .prepare("SELECT columns FROM tables_meta WHERE id = ?")
      .get(tableId) as { columns: string } | undefined;
    if (!table) return notFound("table not found");

    const rows = d
      .prepare(
        "SELECT * FROM records WHERE table_id = ? ORDER BY position ASC, id ASC"
      )
      .all(tableId) as { id: number; data: string; position: number }[];

    const parsed = rows.map((r) => ({ ...r, data: JSON.parse(r.data) }));

    // Filtering in JS rather than SQL because the values live inside a JSON blob;
    // LIKE over `data` would also match column ids and stray quotes. The row count
    // is bounded by the UI's own paging, so this stays cheap.
    const filtered = q
      ? parsed.filter((r) =>
          Object.values(r.data as Record<string, unknown>).some((v) =>
            String(v).toLowerCase().includes(q)
          )
        )
      : parsed;

    return NextResponse.json({ records: filtered });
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
    const tableId = Number(id);
    if (!Number.isInteger(tableId)) return badRequest("bad table id");

    const body = await readJson<{ data?: unknown }>(req);

    const d = db();
    const table = d
      .prepare("SELECT columns FROM tables_meta WHERE id = ?")
      .get(tableId) as { columns: string } | undefined;
    if (!table) return notFound("table not found");

    const columns = JSON.parse(table.columns) as Column[];
    const row = validateRow(columns, body.data ?? {});
    if (!row.ok) return badRequest(row.error!);

    const maxPos = d
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS m FROM records WHERE table_id = ?"
      )
      .get(tableId) as { m: number };

    const info = d
      .prepare(
        "INSERT INTO records (table_id, data, position) VALUES (?, ?, ?)"
      )
      .run(tableId, JSON.stringify(row.value), maxPos.m + 1);

    const record = d
      .prepare("SELECT * FROM records WHERE id = ?")
      .get(info.lastInsertRowid) as { id: number; data: string };
    return NextResponse.json(
      { record: { ...record, data: JSON.parse(record.data) } },
      { status: 201 }
    );
  } catch (err) {
    return handle(err);
  }
}
