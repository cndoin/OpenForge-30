import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";
import { validateColumns } from "@/lib/schema";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const d = db();
    const tables = d
      .prepare(
        `SELECT t.id, t.name, t.columns, t.created_at,
                (SELECT COUNT(*) FROM records r WHERE r.table_id = t.id) AS row_count
         FROM tables_meta t ORDER BY t.id ASC`
      )
      .all() as { id: number; name: string; columns: string; row_count: number }[];

    return NextResponse.json({
      tables: tables.map((t) => ({
        ...t,
        // parse here so the client never has to defend against a string
        columns: JSON.parse(t.columns),
      })),
    });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string; columns?: unknown }>(req);

    const name = (body.name ?? "").trim();
    if (!name) return badRequest("table name is required");
    if (name.length > 120) return badRequest("table name too long");

    const cols = validateColumns(body.columns);
    if (!cols.ok) return badRequest(cols.error!);

    const d = db();
    const info = d
      .prepare("INSERT INTO tables_meta (name, columns) VALUES (?, ?)")
      .run(name, JSON.stringify(cols.value));

    const table = d
      .prepare("SELECT * FROM tables_meta WHERE id = ?")
      .get(info.lastInsertRowid) as {
      id: number;
      name: string;
      columns: string;
      created_at: string;
    };

    return NextResponse.json(
      { table: { ...table, columns: JSON.parse(table.columns) } },
      { status: 201 }
    );
  } catch (err) {
    return handle(err);
  }
}
