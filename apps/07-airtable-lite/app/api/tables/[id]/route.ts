import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { validateColumns } from "@/lib/schema";

export const dynamic = "force-dynamic";

interface TableRow {
  id: number;
  name: string;
  columns: string;
  created_at: string;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const tableId = Number(id);
    if (!Number.isInteger(tableId)) return badRequest("bad table id");

    const d = db();
    const table = d
      .prepare("SELECT * FROM tables_meta WHERE id = ?")
      .get(tableId) as TableRow | undefined;
    if (!table) return notFound("table not found");

    const rows = d
      .prepare(
        "SELECT * FROM records WHERE table_id = ? ORDER BY position ASC, id ASC"
      )
      .all(tableId) as { id: number; data: string; position: number }[];

    return NextResponse.json({
      table: { ...table, columns: JSON.parse(table.columns) },
      records: rows.map((r) => ({ ...r, data: JSON.parse(r.data) })),
    });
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
    const tableId = Number(id);
    if (!Number.isInteger(tableId)) return badRequest("bad table id");

    const body = await readJson<{
      name?: string;
      columns?: unknown;
      add_column?: unknown;
      drop_column?: string;
    }>(req);

    const d = db();
    const table = d
      .prepare("SELECT * FROM tables_meta WHERE id = ?")
      .get(tableId) as TableRow | undefined;
    if (!table) return notFound("table not found");

    const current = JSON.parse(table.columns) as { id: string; name: string }[];

    if (body.name !== undefined) {
      const n = String(body.name).trim();
      if (!n) return badRequest("name cannot be empty");
      d.prepare("UPDATE tables_meta SET name = ? WHERE id = ?").run(n, tableId);
    }

    if (body.columns !== undefined) {
      const cols = validateColumns(body.columns);
      if (!cols.ok) return badRequest(cols.error!);

      const next = cols.value!;
      const keptIds = new Set(next.map((c) => c.id));

      // Dropping a column has to remove its values from every row, otherwise the
      // JSON keeps a key that no longer has a definition -- invisible data that
      // reappears if the user later creates a column with the same id.
      if (keptIds.size < current.length) {
        const rows = d
          .prepare("SELECT id, data FROM records WHERE table_id = ?")
          .all(tableId) as { id: number; data: string }[];
        const update = d.prepare("UPDATE records SET data = ? WHERE id = ?");
        const prune = d.transaction(() => {
          for (const r of rows) {
            const obj = JSON.parse(r.data) as Record<string, unknown>;
            const pruned: Record<string, unknown> = {};
            for (const k of Object.keys(obj)) {
              if (keptIds.has(k)) pruned[k] = obj[k];
            }
            update.run(JSON.stringify(pruned), r.id);
          }
        });
        prune();
      }

      d.prepare("UPDATE tables_meta SET columns = ? WHERE id = ?").run(
        JSON.stringify(next),
        tableId
      );
    }

    const updated = d
      .prepare("SELECT * FROM tables_meta WHERE id = ?")
      .get(tableId) as TableRow;
    return NextResponse.json({
      table: { ...updated, columns: JSON.parse(updated.columns) },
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
    const tableId = Number(id);
    if (!Number.isInteger(tableId)) return badRequest("bad table id");

    const d = db();
    const table = d.prepare("SELECT id FROM tables_meta WHERE id = ?").get(tableId);
    if (!table) return notFound("table not found");

    d.prepare("DELETE FROM records WHERE table_id = ?").run(tableId);
    d.prepare("DELETE FROM tables_meta WHERE id = ?").run(tableId);
    return NextResponse.json({ deleted: tableId });
  } catch (err) {
    return handle(err);
  }
}
