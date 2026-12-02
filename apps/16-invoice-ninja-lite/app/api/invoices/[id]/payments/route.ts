import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { computeTotals, type LineItem } from "@/lib/money";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const invoiceId = Number(id);
    if (!Number.isInteger(invoiceId)) return badRequest("bad invoice id");

    const d = db();
    if (!d.prepare("SELECT id FROM invoices WHERE id = ?").get(invoiceId)) {
      return notFound("invoice not found");
    }

    const payments = d
      .prepare("SELECT * FROM payments WHERE invoice_id = ? ORDER BY id ASC")
      .all(invoiceId);

    const total = d
      .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS n FROM payments WHERE invoice_id = ?")
      .get(invoiceId) as { n: number };

    return NextResponse.json({ payments, paid_cents: total.n });
  } catch (err) {
    return handle(err);
  }
}

/**
 * Record a payment.
 *
 * Two rules:
 *
 *   1. A payment cannot be zero or negative. A negative payment is a refund, and a
 *      refund is a different thing that needs its own record; allowing it here
 *      would let anyone reduce a balance without a matching debit.
 *   2. A payment cannot make the invoice exceed its total. Overpaying is a real
 *      scenario in the world, but it is not this app's job to guess the intent, and
 *      silently accepting it produces a negative balance that breaks the progress
 *      bar and the outstanding total.
 *
 * The cap check and the insert run in one transaction so two simultaneous payments
 * cannot both slip under the limit.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const invoiceId = Number(id);
    if (!Number.isInteger(invoiceId)) return badRequest("bad invoice id");

    const body = await readJson<{ amount_cents?: number; note?: string }>(req);

    const amount = Number(body.amount_cents);
    if (!Number.isInteger(amount)) {
      return badRequest("amount_cents must be a whole number of cents");
    }
    if (amount <= 0) {
      return badRequest("a payment must be greater than zero");
    }

    const d = db();

    const invoice = d
      .prepare(
        `SELECT i.id, i.discount_cents, c.tax_rate
         FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = ?`
      )
      .get(invoiceId) as
      | { id: number; discount_cents: number; tax_rate: number }
      | undefined;
    if (!invoice) return notFound("invoice not found");

    const items = d
      .prepare("SELECT * FROM line_items WHERE invoice_id = ?")
      .all(invoiceId) as LineItem[];

    if (items.length === 0) {
      return badRequest("this invoice has no line items, so it has no total to pay");
    }

    const totals = computeTotals(items, invoice.tax_rate, invoice.discount_cents);

    // An explicit discriminated union, because TypeScript cannot narrow a union of
    // structurally-overlapping object literals returned from an inferred callback:
    // `"error" in result` left `result.error` as `string | undefined`.
    type RecordResult =
      | { kind: "error"; message: string }
      | { kind: "ok"; paid: number; total: number };

    const record = d.transaction((): RecordResult => {
      const existing = d
        .prepare(
          "SELECT COALESCE(SUM(amount_cents), 0) AS n FROM payments WHERE invoice_id = ?"
        )
        .get(invoiceId) as { n: number };

      const remaining = totals.total_cents - existing.n;
      if (remaining <= 0) {
        return { kind: "error", message: "this invoice is already paid in full" };
      }
      if (amount > remaining) {
        return {
          kind: "error",
          message: `that is more than the outstanding balance of ${remaining} cents`,
        };
      }

      d.prepare(
        "INSERT INTO payments (invoice_id, amount_cents, note) VALUES (?, ?, ?)"
      ).run(invoiceId, amount, String(body.note ?? "").slice(0, 500));

      // Keep the cached column in step with the payments, so a query that only
      // reads invoices is not wrong.
      const total = d
        .prepare(
          "SELECT COALESCE(SUM(amount_cents), 0) AS n FROM payments WHERE invoice_id = ?"
        )
        .get(invoiceId) as { n: number };

      d.prepare("UPDATE invoices SET paid_cents = ? WHERE id = ?").run(
        total.n,
        invoiceId
      );

      return { kind: "ok", paid: total.n, total: totals.total_cents };
    });

    const result = record();
    if (result.kind === "error") return badRequest(result.message);

    return NextResponse.json(
      { paid: result.paid, total: result.total },
      { status: 201 }
    );
  } catch (err) {
    return handle(err);
  }
}
