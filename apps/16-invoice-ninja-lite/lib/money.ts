/**
 * Money arithmetic.
 *
 * ============================ THE RULE ======================================
 *
 * Every amount in this app is an INTEGER NUMBER OF CENTS. Never a float.
 *
 * 0.1 + 0.2 !== 0.3 is the famous version, but the failure that actually hurts in
 * an invoicing tool is quieter: a subtotal computed in floats can land one cent
 * below the sum of the same line items computed in a different order, and a client
 * who adds your invoice up by hand finds a discrepancy. On a tax return or an audit
 * that is not a cosmetic bug.
 *
 * So:
 *   - storage: INTEGER cents
 *   - arithmetic: integer throughout
 *   - the only float operation is unit_cents * quantity, which is exact for the
 *     ranges involved, and percentage maths, which is explicitly rounded
 *
 * ============================ ROUNDING ======================================
 *
 * Tax and discount rounding need a stated direction, because "round" is ambiguous
 * and the choice is visible in the total. This app rounds HALF UP (away from zero
 * for positive amounts), which is what a printed invoice is expected to do, and the
 * choice lives in exactly one function so it cannot vary between call sites.
 */

export interface LineItem {
  description: string;
  quantity: number;
  unit_cents: number;
}

export interface Totals {
  subtotal_cents: number;
  discount_cents: number;
  taxable_cents: number;
  tax_cents: number;
  total_cents: number;
}

/** Round half away from zero. The one rounding rule in the app. */
export function roundHalfUp(value: number): number {
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

/**
 * Compute an invoice's totals.
 *
 * Order matters and is part of the contract:
 *
 *   subtotal  = sum(quantity * unit_cents)
 *   taxable   = subtotal - discount     (a discount reduces the taxable base)
 *   tax       = taxable * rate          (rounded once, not per line)
 *   total     = taxable + tax
 *
 * Tax is rounded ONCE on the discounted subtotal, not per line item. Rounding per
 * line and adding produces a different total than rounding the total, and invoices
 * that do the former are the ones accountants complain about. There is a test that
 * demonstrates the difference.
 */
export function computeTotals(
  items: LineItem[],
  taxRatePercent: number,
  discountCents = 0
): Totals {
  const subtotal = items.reduce(
    (sum, item) => sum + item.quantity * item.unit_cents,
    0
  );

  // A discount cannot exceed the invoice, and cannot be negative.
  const discount = Math.max(0, Math.min(Math.trunc(discountCents), subtotal));

  const taxable = subtotal - discount;

  const rate = Number.isFinite(taxRatePercent) ? taxRatePercent : 0;
  const safeRate = Math.max(0, Math.min(rate, 100));

  // One rounding operation on the whole taxable base.
  const tax = roundHalfUp((taxable * safeRate) / 100);

  return {
    subtotal_cents: subtotal,
    discount_cents: discount,
    taxable_cents: taxable,
    tax_cents: tax,
    total_cents: taxable + tax,
  };
}

/** Format cents for display. Never accepts a float. */
export function formatCents(cents: number, currency = "USD"): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const body = `${whole.toLocaleString("en-US")}.${String(frac).padStart(2, "0")}`;
  return `${negative ? "-" : ""}${currencySymbol(currency)}${body}`;
}

export function currencySymbol(code: string): string {
  switch (code) {
    case "EUR":
      return "€";
    case "GBP":
      return "£";
    case "JPY":
      return "¥";
    case "CNY":
      return "¥";
    default:
      return "$";
  }
}

/**
 * Parse a money string typed by a human into cents.
 *
 * Accepts "12", "12.5", "12.50", "1,234.56", "$12.50". Rejects anything with more
 * than two decimal places rather than silently truncating, because a user who types
 * 12.345 needs to know the value was not what they entered.
 */
export function parseCents(raw: string): { ok: true; cents: number } | { ok: false; error: string } {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/[,$£€¥\s]/g, "");

  if (!cleaned) return { ok: false, error: "an amount is required" };
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) {
    return { ok: false, error: "amounts may have at most two decimal places" };
  }

  const negative = cleaned.startsWith("-");
  const digits = negative ? cleaned.slice(1) : cleaned;
  const [whole, frac = ""] = digits.split(".");
  const cents =
    Number(whole) * 100 + Number((frac + "00").slice(0, 2));

  if (!Number.isSafeInteger(cents)) return { ok: false, error: "amount is too large" };

  return { ok: true, cents: negative ? -cents : cents };
}

export const INVOICE_STATUSES = ["draft", "sent", "paid", "overdue", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/**
 * Derive an invoice's status from its payments and dates.
 *
 * Like the other apps: the stored column is an override for `draft` and `void`, but
 * whether an invoice is paid is a FACT about the payments, not an opinion somebody
 * sets. An invoice marked paid with no payments is exactly the kind of record that
 * makes a bookkeeper distrust the whole system.
 */
export function deriveStatus(
  stored: string,
  totalCents: number,
  paidCents: number,
  dueDate: string,
  now = new Date()
): InvoiceStatus {
  if (stored === "void") return "void";
  if (stored === "draft") return "draft";

  if (totalCents > 0 && paidCents >= totalCents) return "paid";

  const due = new Date(dueDate + "T23:59:59Z");
  if (!Number.isNaN(due.getTime()) && due.getTime() < now.getTime()) {
    return "overdue";
  }

  return "sent";
}

/** How much is still owed. Never negative. */
export function balanceCents(totalCents: number, paidCents: number): number {
  return Math.max(0, totalCents - paidCents);
}

/** Part payment as a percentage, for the progress bar. */
export function paidPercent(totalCents: number, paidCents: number): number {
  if (totalCents <= 0) return paidCents > 0 ? 100 : 0;
  return Math.min(100, Math.round((paidCents / totalCents) * 100));
}
