import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  balanceCents,
  computeTotals,
  deriveStatus,
  paidPercent,
  type InvoiceStatus,
  type LineItem,
} from "@/lib/money";

export const dynamic = "force-dynamic";

interface InvoiceRow {
  id: number;
  number: string;
  client_id: number;
  status: string;
  issue_date: string;
  due_date: string;
  currency: string;
  notes: string;
  discount_cents: number;
  paid_cents: number;
  created_at: string;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    const d = db();

    if (Number.isInteger(id)) {
      const invoice = d
        .prepare(
          `SELECT i.*, c.name AS client_name, c.email AS client_email,
                  c.address AS client_address, c.tax_rate
           FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = ?`
        )
        .get(id) as (InvoiceRow & { tax_rate: number; client_name: string }) | undefined;
      if (!invoice) return notFound("invoice not found");

      const items = d
        .prepare(
          "SELECT * FROM line_items WHERE invoice_id = ? ORDER BY position ASC, id ASC"
        )
        .all(id) as (LineItem & { id: number })[];

      const payments = d
        .prepare("SELECT * FROM payments WHERE invoice_id = ? ORDER BY id ASC")
        .all(id) as { id: number; amount_cents: number; note: string; paid_at: string }[];

      const totals = computeTotals(items, invoice.tax_rate, invoice.discount_cents);

      // The paid total is the SUM of the payments, not the stored column. The stored
      // column is a cache; the payments are the record.
      const paid = payments.reduce((n, p) => n + p.amount_cents, 0);

      const status = deriveStatus(
        invoice.status,
        totals.total_cents,
        paid,
        invoice.due_date
      );

      return NextResponse.json({
        invoice: { ...invoice, status, paid_cents: paid },
        items,
        payments,
        totals,
        balance: balanceCents(totals.total_cents, paid),
        paidPercent: paidPercent(totals.total_cents, paid),
      });
    }

    const invoices = d
      .prepare(
        `SELECT i.*, c.name AS client_name, c.tax_rate
         FROM invoices i JOIN clients c ON c.id = i.client_id
         ORDER BY i.id DESC`
      )
      .all() as (InvoiceRow & { tax_rate: number; client_name: string })[];

    // Totals are computed per invoice from its line items and payments, in one
    // query each. A correlated SUM in SQL would be faster but the rounding rule
    // lives in computeTotals and having two implementations of it is how the
    // dashboard and the invoice page start disagreeing.
    const enriched = invoices.map((inv) => {
      const items = d
        .prepare("SELECT * FROM line_items WHERE invoice_id = ? ORDER BY position ASC")
        .all(inv.id) as LineItem[];
      const payments = d
        .prepare("SELECT amount_cents FROM payments WHERE invoice_id = ?")
        .all(inv.id) as { amount_cents: number }[];

      const totals = computeTotals(items, inv.tax_rate, inv.discount_cents);
      const paid = payments.reduce((n, p) => n + p.amount_cents, 0);

      return {
        ...inv,
        status: deriveStatus(inv.status, totals.total_cents, paid, inv.due_date),
        total_cents: totals.total_cents,
        paid_cents: paid,
        balance_cents: balanceCents(totals.total_cents, paid),
      };
    });

    const summary = {
      outstanding: enriched
        .filter((i) => i.status !== "void" && i.status !== "draft")
        .reduce((n, i) => n + i.balance_cents, 0),
      overdue: enriched
        .filter((i) => i.status === "overdue")
        .reduce((n, i) => n + i.balance_cents, 0),
      paid: enriched
        .filter((i) => i.status === "paid")
        .reduce((n, i) => n + i.total_cents, 0),
      count: enriched.length,
    };

    return NextResponse.json({ invoices: enriched, summary });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      client_id?: number;
      issue_date?: string;
      due_date?: string;
      currency?: string;
      notes?: string;
      discount_cents?: number;
      items?: { description: string; quantity: number; unit_cents: number }[];
      status?: string;
    }>(req);

    const clientId = Number(body.client_id);
    if (!Number.isInteger(clientId)) return badRequest("client_id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM clients WHERE id = ?").get(clientId)) {
      return badRequest("that client does not exist");
    }

    const issueDate = String(body.issue_date ?? "").trim();
    const dueDate = String(body.due_date ?? "").trim();

    for (const [label, value] of [
      ["issue_date", issueDate],
      ["due_date", dueDate],
    ] as const) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return badRequest(`${label} must be an ISO date (YYYY-MM-DD)`);
      }
      const parsed = new Date(value + "T00:00:00Z");
      if (
        Number.isNaN(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== value
      ) {
        return badRequest(`${label} is not a real calendar date`);
      }
    }

    if (dueDate < issueDate) {
      return badRequest("the due date cannot be before the issue date");
    }

    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) return badRequest("an invoice needs at least one line item");
    if (items.length > 200) return badRequest("at most 200 line items");

    const cleaned: LineItem[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || typeof item !== "object") {
        return badRequest(`line item ${i} is invalid`);
      }

      const description = String(item.description ?? "").trim();
      if (!description) return badRequest(`line item ${i} needs a description`);
      if (description.length > 500) return badRequest(`line item ${i} description too long`);

      const quantity = Number(item.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100_000) {
        return badRequest(`line item ${i} needs a whole quantity of at least 1`);
      }

      const unitCents = Number(item.unit_cents);
      if (!Number.isInteger(unitCents) || unitCents < 0) {
        return badRequest(`line item ${i} needs a whole number of cents`);
      }
      if (unitCents > 1_000_000_000) {
        return badRequest(`line item ${i} unit price is too large`);
      }

      cleaned.push({ description, quantity, unit_cents: unitCents });
    }

    const discount = Number(body.discount_cents ?? 0);
    if (!Number.isInteger(discount) || discount < 0) {
      return badRequest("discount_cents must be a whole number of cents");
    }

    const currency = ["USD", "EUR", "GBP", "JPY", "CNY"].includes(
      String(body.currency)
    )
      ? String(body.currency)
      : "USD";

    const status = ["draft", "sent", "paid", "overdue", "void"].includes(
      String(body.status)
    )
      ? String(body.status)
      : "draft";

    const create = d.transaction(() => {
      // Invoice numbers are allocated inside the transaction so two invoices
      // created at once cannot get the same number.
      const last = d
        .prepare(
          "SELECT number FROM invoices ORDER BY id DESC LIMIT 1"
        )
        .get() as { number: string } | undefined;

      let nextSeq = 1;
      if (last) {
        const parsed = Number(last.number.replace(/^INV-/, ""));
        if (Number.isInteger(parsed)) nextSeq = parsed + 1;
      }

      let number = `INV-${String(nextSeq).padStart(4, "0")}`;
      // guard against a number that somehow already exists
      let attempts = 0;
      while (d.prepare("SELECT id FROM invoices WHERE number = ?").get(number)) {
        attempts++;
        if (attempts > 1000) throw new Error("could not allocate an invoice number");
        nextSeq++;
        number = `INV-${String(nextSeq).padStart(4, "0")}`;
      }

      const info = d
        .prepare(
          `INSERT INTO invoices (number, client_id, status, issue_date, due_date, currency, notes, discount_cents)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          number,
          clientId,
          status,
          issueDate,
          dueDate,
          currency,
          String(body.notes ?? "").slice(0, 2000),
          discount
        );

      const invoiceId = Number(info.lastInsertRowid);

      const insert = d.prepare(
        `INSERT INTO line_items (invoice_id, description, quantity, unit_cents, position)
         VALUES (?, ?, ?, ?, ?)`
      );
      cleaned.forEach((item, i) => {
        insert.run(invoiceId, item.description, item.quantity, item.unit_cents, i);
      });

      return invoiceId;
    });

    const id = create();
    return NextResponse.json({ id }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await readJson<{
      id?: number;
      status?: string;
    }>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id)) return badRequest("invoice id is required");

    const d = db();
    const invoice = d
      .prepare("SELECT status FROM invoices WHERE id = ?")
      .get(id) as { status: string } | undefined;
    if (!invoice) return notFound("invoice not found");

    if (body.status !== undefined) {
      const allowed: InvoiceStatus[] = ["draft", "sent", "paid", "overdue", "void"];
      if (!allowed.includes(body.status as InvoiceStatus)) {
        return badRequest(`unknown status: ${body.status}`);
      }

      // Marking an invoice "paid" by hand is refused unless the payments actually
      // cover it. A record that says paid with no money received is the kind of
      // thing that makes somebody distrust the whole ledger.
      if (body.status === "paid") {
        const items = d
          .prepare("SELECT * FROM line_items WHERE invoice_id = ?")
          .all(id) as LineItem[];
        const client = d
          .prepare(
            "SELECT c.tax_rate FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = ?"
          )
          .get(id) as { tax_rate: number };
        const discount = d
          .prepare("SELECT discount_cents FROM invoices WHERE id = ?")
          .get(id) as { discount_cents: number };
        const paid = d
          .prepare(
            "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM payments WHERE invoice_id = ?"
          )
          .get(id) as { total: number };

        const totals = computeTotals(items, client.tax_rate, discount.discount_cents);
        if (paid.total < totals.total_cents) {
          return badRequest(
            "an invoice cannot be marked paid: the recorded payments do not cover the total"
          );
        }
      }

      d.prepare("UPDATE invoices SET status = ? WHERE id = ?").run(
        body.status,
        id
      );
    }

    const updated = d.prepare("SELECT * FROM invoices WHERE id = ?").get(id);
    return NextResponse.json({ invoice: updated });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const rawId = url.searchParams.get("id");
    const id = rawId === null || rawId.trim() === "" ? NaN : Number(rawId);
    if (!Number.isInteger(id)) return badRequest("invoice id is required");

    const d = db();
    if (!d.prepare("SELECT id FROM invoices WHERE id = ?").get(id)) {
      return notFound("invoice not found");
    }

    d.prepare("DELETE FROM line_items WHERE invoice_id = ?").run(id);
    d.prepare("DELETE FROM payments WHERE invoice_id = ?").run(id);
    d.prepare("DELETE FROM invoices WHERE id = ?").run(id);
    return NextResponse.json({ deleted: id });
  } catch (err) {
    return handle(err);
  }
}
