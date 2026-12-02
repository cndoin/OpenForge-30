import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const clients = db()
      .prepare(
        `SELECT c.*,
                (SELECT COUNT(*) FROM invoices i WHERE i.client_id = c.id) AS invoice_count
         FROM clients c ORDER BY c.name ASC`
      )
      .all();
    return NextResponse.json({ clients });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      name?: string;
      email?: string;
      address?: string;
      tax_rate?: number;
    }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("a client name is required");
    if (name.length > 200) return badRequest("client name too long");

    const email = String(body.email ?? "").trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return badRequest("that email address does not look valid");
    }

    const rate = Number(body.tax_rate ?? 0);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      return badRequest("tax rate must be between 0 and 100");
    }

    const d = db();
    const info = d
      .prepare(
        "INSERT INTO clients (name, email, address, tax_rate) VALUES (?, ?, ?, ?)"
      )
      .run(name, email, String(body.address ?? "").slice(0, 1000), rate);

    const client = d.prepare("SELECT * FROM clients WHERE id = ?").get(
      info.lastInsertRowid
    );
    return NextResponse.json({ client }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("client id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM clients WHERE id = ?").get(id)) {
      return badRequest("client not found");
    }

    const invoices = d
      .prepare("SELECT id FROM invoices WHERE client_id = ?")
      .all(id) as { id: number }[];

    for (const inv of invoices) {
      d.prepare("DELETE FROM line_items WHERE invoice_id = ?").run(inv.id);
      d.prepare("DELETE FROM payments WHERE invoice_id = ?").run(inv.id);
    }
    d.prepare("DELETE FROM invoices WHERE client_id = ?").run(id);
    d.prepare("DELETE FROM clients WHERE id = ?").run(id);

    return NextResponse.json({ deleted: id, invoices: invoices.length });
  } catch (err) {
    return handle(err);
  }
}
