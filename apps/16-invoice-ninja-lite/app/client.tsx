"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Plus,
  Trash2,
  ArrowLeft,
  AlertTriangle,
  Check,
  FileText,
  DollarSign,
  Clock,
  Users,
  Send,
} from "lucide-react";

interface Client {
  id: number;
  name: string;
  email: string;
  tax_rate: number;
  invoice_count: number;
}

interface InvoiceRow {
  id: number;
  number: string;
  client_name: string;
  status: string;
  issue_date: string;
  due_date: string;
  currency: string;
  total_cents: number;
  paid_cents: number;
  balance_cents: number;
}

interface Detail {
  invoice: {
    id: number;
    number: string;
    client_name: string;
    client_email: string;
    client_address: string;
    status: string;
    issue_date: string;
    due_date: string;
    currency: string;
    notes: string;
    tax_rate: number;
  };
  items: { id: number; description: string; quantity: number; unit_cents: number }[];
  payments: { id: number; amount_cents: number; note: string; paid_at: string }[];
  totals: {
    subtotal_cents: number;
    discount_cents: number;
    taxable_cents: number;
    tax_cents: number;
    total_cents: number;
  };
  balance: number;
  paidPercent: number;
}

const STATUS_STYLE: Record<string, string> = {
  draft: "bg-slate-800 text-slate-300",
  sent: "bg-sky-950 text-sky-300",
  paid: "bg-emerald-950 text-emerald-300",
  overdue: "bg-red-950 text-red-300",
  void: "bg-slate-900 text-slate-600",
};

function money(cents: number, currency = "USD"): string {
  const sym =
    currency === "EUR" ? "€" : currency === "GBP" ? "£" : currency === "JPY" || currency === "CNY" ? "¥" : "$";
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  return `${negative ? "-" : ""}${sym}${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
}

/** Parse a typed amount into cents without floating point. Mirrors lib/money.ts. */
function parseCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/[,$£€¥\s]/g, "");
  if (!cleaned) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
}

export default function Client() {
  const [clients, setClients] = useState<Client[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [summary, setSummary] = useState({
    outstanding: 0,
    overdue: 0,
    paid: 0,
    count: 0,
  });
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"invoices" | "clients">("invoices");

  const [newClient, setNewClient] = useState({ name: "", email: "", tax_rate: "0" });
  const [showNewClient, setShowNewClient] = useState(false);

  const [draft, setDraft] = useState({
    client_id: "",
    issue_date: new Date().toISOString().slice(0, 10),
    due_date: new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10),
    currency: "USD",
    notes: "",
    discount: "",
    items: [{ description: "", quantity: "1", unit: "" }],
  });
  const [showNewInvoice, setShowNewInvoice] = useState(false);

  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentNote, setPaymentNote] = useState("");

  const load = useCallback(async () => {
    const [c, i] = await Promise.all([
      fetch("/api/clients", { cache: "no-store" }),
      fetch("/api/invoices", { cache: "no-store" }),
    ]);
    if (c.ok) setClients((await c.json()).clients ?? []);
    if (i.ok) {
      const data = await i.json();
      setInvoices(data.invoices ?? []);
      setSummary(data.summary);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function openInvoice(id: number) {
    const r = await fetch(`/api/invoices?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    setDetail(await r.json());
    setPaymentAmount("");
    setPaymentNote("");
  }

  async function createClient() {
    setError(null);
    const r = await fetch("/api/clients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newClient.name,
        email: newClient.email,
        tax_rate: Number(newClient.tax_rate || 0),
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the client");
      return;
    }
    setNewClient({ name: "", email: "", tax_rate: "0" });
    setShowNewClient(false);
    await load();
  }

  async function createInvoice() {
    setError(null);

    const items = draft.items.map((it) => ({
      description: it.description,
      quantity: Number(it.quantity),
      unit_cents: parseCents(it.unit) ?? 0,
    }));

    // validate before sending, so the user sees which row is wrong
    for (let i = 0; i < draft.items.length; i++) {
      if (!draft.items[i].description.trim()) {
        setError(`line ${i + 1} needs a description`);
        return;
      }
      if (parseCents(draft.items[i].unit) === null) {
        setError(`line ${i + 1} needs a valid amount`);
        return;
      }
    }

    const discount = draft.discount.trim() ? parseCents(draft.discount) : 0;
    if (discount === null) {
      setError("the discount needs to be a valid amount");
      return;
    }

    const r = await fetch("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: Number(draft.client_id),
        issue_date: draft.issue_date,
        due_date: draft.due_date,
        currency: draft.currency,
        notes: draft.notes,
        discount_cents: discount,
        items,
        status: "sent",
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the invoice");
      return;
    }

    setDraft({
      client_id: "",
      issue_date: new Date().toISOString().slice(0, 10),
      due_date: new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10),
      currency: "USD",
      notes: "",
      discount: "",
      items: [{ description: "", quantity: "1", unit: "" }],
    });
    setShowNewInvoice(false);
    await load();
    await openInvoice(data.id);
  }

  async function addPayment() {
    if (!detail) return;
    setError(null);

    const cents = parseCents(paymentAmount);
    if (cents === null) {
      setError("that is not a valid amount");
      return;
    }

    const r = await fetch(`/api/invoices/${detail.invoice.id}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_cents: cents, note: paymentNote }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not record the payment");
      return;
    }
    setPaymentAmount("");
    setPaymentNote("");
    await openInvoice(detail.invoice.id);
    await load();
  }

  async function markStatus(id: number, status: string) {
    const r = await fetch("/api/invoices", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, status }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not change the status");
      return;
    }
    await load();
    if (detail?.invoice.id === id) await openInvoice(id);
  }

  const draftPreview = useMemo(() => {
    const items = draft.items.map((it) => ({
      description: it.description,
      quantity: Number(it.quantity) || 0,
      unit_cents: parseCents(it.unit) ?? 0,
    }));
    const subtotal = items.reduce((n, i) => n + i.quantity * i.unit_cents, 0);
    const discount = draft.discount.trim() ? (parseCents(draft.discount) ?? 0) : 0;
    const taxable = Math.max(0, subtotal - discount);
    const client = clients.find((c) => String(c.id) === draft.client_id);
    const rate = client?.tax_rate ?? 0;
    const tax = Math.round((taxable * rate) / 100);
    return { subtotal, discount, taxable, tax, total: taxable + tax, rate };
  }, [draft, clients]);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <FileText size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Invoice Ninja Lite
        </span>

        {detail ? (
          <button
            data-testid="back"
            onClick={() => {
              setDetail(null);
              setError(null);
            }}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-400 hover:text-white"
          >
            <ArrowLeft size={11} /> all invoices
          </button>
        ) : (
          <div className="ml-2 flex gap-1">
            {(["invoices", "clients"] as const).map((t) => (
              <button
                key={t}
                data-testid={`tab-${t}`}
                onClick={() => setTab(t)}
                className={`rounded px-2 py-1 text-xs capitalize ${
                  tab === t ? "bg-[#1e2635] text-white" : "text-slate-500"
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        )}

        <span data-testid="invoice-count" className="ml-auto text-[10px] text-slate-500">
          {summary.count} invoice{summary.count === 1 ? "" : "s"}
        </span>
      </header>

      {error ? (
        <div
          data-testid="error-banner"
          className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-3 py-1 text-xs text-red-300"
        >
          <AlertTriangle size={11} /> {error}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <main className="min-h-0 flex-1 overflow-y-auto p-4">
        {detail ? (
          <div className="mx-auto max-w-2xl">
            <div className="mb-2 flex items-center gap-2">
              <h2 className="font-mono text-lg font-semibold text-white">
                {detail.invoice.number}
              </h2>
              <span
                data-testid="detail-status"
                className={`rounded px-2 py-0.5 text-[10px] ${STATUS_STYLE[detail.invoice.status]}`}
              >
                {detail.invoice.status}
              </span>
              <div className="ml-auto flex gap-1">
                {detail.invoice.status !== "void" ? (
                  <>
                    <button
                      data-testid="mark-void"
                      onClick={() => markStatus(detail.invoice.id, "void")}
                      className="rounded bg-[#1e2635] px-2 py-0.5 text-[10px] text-slate-300"
                    >
                      void
                    </button>
                    <button
                      data-testid="mark-paid"
                      onClick={() => markStatus(detail.invoice.id, "paid")}
                      className="rounded bg-[#1e2635] px-2 py-0.5 text-[10px] text-slate-300"
                    >
                      mark paid
                    </button>
                  </>
                ) : null}
                <button
                  aria-label="Delete invoice"
                  data-testid="delete-invoice"
                  onClick={async () => {
                    if (!confirm("Delete this invoice?")) return;
                    await fetch(`/api/invoices?id=${detail.invoice.id}`, {
                      method: "DELETE",
                    });
                    setDetail(null);
                    await load();
                  }}
                  className="text-slate-600 hover:text-red-400"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>

            <div className="mb-3 rounded border border-line bg-white p-4 text-slate-900">
              <div className="mb-3 flex items-start justify-between">
                <div>
                  <div className="text-base font-semibold">
                    {detail.invoice.client_name}
                  </div>
                  {detail.invoice.client_email ? (
                    <div className="text-[10px] text-slate-600">
                      {detail.invoice.client_email}
                    </div>
                  ) : null}
                  {detail.invoice.client_address ? (
                    <div className="mt-0.5 whitespace-pre-wrap text-[10px] text-slate-600">
                      {detail.invoice.client_address}
                    </div>
                  ) : null}
                </div>
                <div className="text-right text-[10px] text-slate-600">
                  <div>Issued {detail.invoice.issue_date}</div>
                  <div>Due {detail.invoice.due_date}</div>
                </div>
              </div>

              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr className="border-b border-slate-300">
                    <th className="py-1 text-left font-medium text-slate-500">
                      Description
                    </th>
                    <th className="py-1 text-right font-medium text-slate-500">Qty</th>
                    <th className="py-1 text-right font-medium text-slate-500">Unit</th>
                    <th className="py-1 text-right font-medium text-slate-500">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.items.map((it) => (
                    <tr key={it.id} className="border-b border-slate-100">
                      <td className="py-1">{it.description}</td>
                      <td className="py-1 text-right">{it.quantity}</td>
                      <td className="py-1 text-right">
                        {money(it.unit_cents, detail.invoice.currency)}
                      </td>
                      <td
                        data-testid={`line-total-${it.id}`}
                        className="py-1 text-right tabular-nums"
                      >
                        {money(it.quantity * it.unit_cents, detail.invoice.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="mt-2 ml-auto w-48 space-y-0.5 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-slate-500">Subtotal</span>
                  <span data-testid="subtotal">
                    {money(detail.totals.subtotal_cents, detail.invoice.currency)}
                  </span>
                </div>
                {detail.totals.discount_cents > 0 ? (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Discount</span>
                    <span data-testid="discount">
                      −{money(detail.totals.discount_cents, detail.invoice.currency)}
                    </span>
                  </div>
                ) : null}
                <div className="flex justify-between">
                  <span className="text-slate-500">
                    Tax ({detail.invoice.tax_rate}%)
                  </span>
                  <span data-testid="tax">
                    {money(detail.totals.tax_cents, detail.invoice.currency)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-slate-300 pt-0.5 font-semibold">
                  <span>Total</span>
                  <span data-testid="total">
                    {money(detail.totals.total_cents, detail.invoice.currency)}
                  </span>
                </div>
                {detail.payments.length > 0 ? (
                  <>
                    <div className="flex justify-between text-emerald-700">
                      <span>Paid</span>
                      <span data-testid="paid">
                        −{money(detail.payments.reduce((n, p) => n + p.amount_cents, 0), detail.invoice.currency)}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-slate-300 pt-0.5 font-semibold">
                      <span>Balance</span>
                      <span data-testid="balance">
                        {money(detail.balance, detail.invoice.currency)}
                      </span>
                    </div>
                  </>
                ) : null}
              </div>

              {detail.invoice.notes ? (
                <p className="mt-3 border-t border-slate-200 pt-2 text-[10px] text-slate-600">
                  {detail.invoice.notes}
                </p>
              ) : null}
            </div>

            <div className="mb-3">
              <div className="mb-1 flex items-center justify-between text-[10px] text-slate-500">
                <span>Payment progress</span>
                <span data-testid="paid-percent">{detail.paidPercent}%</span>
              </div>
              <div className="h-1.5 rounded bg-[#1e2635]">
                <div
                  className="h-1.5 rounded bg-emerald-500 transition-all"
                  style={{ width: `${detail.paidPercent}%` }}
                />
              </div>
            </div>

            <section className="mb-3 rounded border border-line bg-panel p-2">
              <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                <DollarSign size={9} /> Record a payment
              </h3>
              <div className="flex gap-1">
                <input
                  data-testid="payment-amount"
                  value={paymentAmount}
                  onChange={(e) => setPaymentAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-28 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                />
                <input
                  data-testid="payment-note"
                  value={paymentNote}
                  onChange={(e) => setPaymentNote(e.target.value)}
                  placeholder="note (optional)"
                  className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                />
                <button
                  data-testid="add-payment"
                  onClick={addPayment}
                  className="flex items-center gap-1 rounded bg-[#2563eb] px-2.5 py-1 text-[11px] text-white hover:bg-[#1d4ed8]"
                >
                  <Send size={9} /> Record
                </button>
              </div>

              <ul data-testid="payment-list" className="mt-1 space-y-0.5">
                {detail.payments.length === 0 ? (
                  <li className="text-[10px] text-slate-600">No payments recorded.</li>
                ) : null}
                {detail.payments.map((p) => (
                  <li
                    key={p.id}
                    data-testid={`payment-${p.id}`}
                    className="flex items-center gap-2 text-[10px] text-slate-500"
                  >
                    <span className="w-20 text-slate-600">{p.paid_at.slice(0, 10)}</span>
                    <span className="w-20 text-right font-mono text-emerald-400">
                      {money(p.amount_cents, detail.invoice.currency)}
                    </span>
                    <span className="flex-1 truncate">{p.note || "—"}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        ) : tab === "clients" ? (
          <div className="mx-auto max-w-2xl">
            <div className="mb-2 flex items-center gap-2">
              <h1 className="text-sm text-slate-300">Clients</h1>
              <button
                data-testid="new-client-toggle"
                onClick={() => setShowNewClient((v) => !v)}
                className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
              >
                <Plus size={10} /> New client
              </button>
            </div>

            {showNewClient ? (
              <div className="mb-2 flex gap-1 rounded border border-line bg-panel p-2">
                <input
                  data-testid="client-name"
                  value={newClient.name}
                  onChange={(e) =>
                    setNewClient({ ...newClient, name: e.target.value })
                  }
                  placeholder="Client name"
                  className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                />
                <input
                  data-testid="client-email"
                  value={newClient.email}
                  onChange={(e) =>
                    setNewClient({ ...newClient, email: e.target.value })
                  }
                  placeholder="email"
                  className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                />
                <input
                  data-testid="client-tax"
                  value={newClient.tax_rate}
                  onChange={(e) =>
                    setNewClient({ ...newClient, tax_rate: e.target.value })
                  }
                  placeholder="tax %"
                  className="w-16 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                />
                <button
                  data-testid="create-client"
                  onClick={createClient}
                  className="rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
                >
                  Add
                </button>
              </div>
            ) : null}

            <ul data-testid="client-list" className="space-y-1">
              {clients.map((c) => (
                <li
                  key={c.id}
                  data-testid={`client-${c.id}`}
                  className="flex items-center gap-2 rounded border border-line bg-panel px-2 py-1.5"
                >
                  <Users size={12} className="text-slate-500" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-slate-100">{c.name}</div>
                    <div className="text-[10px] text-slate-600">
                      {c.email || "no email"} · {c.tax_rate}% tax ·{" "}
                      {c.invoice_count} invoices
                    </div>
                  </div>
                  <button
                    aria-label="Delete client"
                    data-testid={`delete-client-${c.id}`}
                    onClick={async () => {
                      if (!confirm("Delete this client and all their invoices?")) return;
                      const r = await fetch(`/api/clients?id=${c.id}`, {
                        method: "DELETE",
                      });
                      if (!r.ok) {
                        setError((await r.json()).error ?? "could not delete");
                        return;
                      }
                      await load();
                    }}
                    className="text-slate-600 hover:text-red-400"
                  >
                    <Trash2 size={10} />
                  </button>
                </li>
              ))}
              {clients.length === 0 ? (
                <li className="py-6 text-center text-[11px] text-slate-600">
                  Add a client first.
                </li>
              ) : null}
            </ul>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl">
            <div className="mb-3 grid grid-cols-3 gap-2">
              <div className="rounded border border-line bg-panel px-3 py-2">
                <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                  <Clock size={10} /> Outstanding
                </div>
                <div data-testid="kpi-outstanding" className="mt-0.5 text-xl font-semibold text-white">
                  {money(summary.outstanding)}
                </div>
              </div>
              <div className="rounded border border-line bg-panel px-3 py-2">
                <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                  <AlertTriangle size={10} /> Overdue
                </div>
                <div data-testid="kpi-overdue" className="mt-0.5 text-xl font-semibold text-red-400">
                  {money(summary.overdue)}
                </div>
              </div>
              <div className="rounded border border-line bg-panel px-3 py-2">
                <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                  <Check size={10} /> Paid
                </div>
                <div data-testid="kpi-paid" className="mt-0.5 text-xl font-semibold text-emerald-400">
                  {money(summary.paid)}
                </div>
              </div>
            </div>

            <div className="mb-2 flex items-center gap-2">
              <h1 className="text-sm text-slate-300">Invoices</h1>
              <button
                data-testid="new-invoice-toggle"
                onClick={() => setShowNewInvoice((v) => !v)}
                className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
              >
                <Plus size={10} /> New invoice
              </button>
            </div>

            {showNewInvoice ? (
              <div className="mb-2 rounded border border-line bg-panel p-2">
                <div className="mb-1 flex gap-1">
                  <select
                    data-testid="invoice-client"
                    value={draft.client_id}
                    onChange={(e) => setDraft({ ...draft, client_id: e.target.value })}
                    className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                  >
                    <option value="">choose a client</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.tax_rate}%)
                      </option>
                    ))}
                  </select>
                  <input
                    data-testid="invoice-issue"
                    type="date"
                    value={draft.issue_date}
                    onChange={(e) =>
                      setDraft({ ...draft, issue_date: e.target.value })
                    }
                    className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                  />
                  <input
                    data-testid="invoice-due"
                    type="date"
                    value={draft.due_date}
                    onChange={(e) => setDraft({ ...draft, due_date: e.target.value })}
                    className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                  />
                  <select
                    data-testid="invoice-currency"
                    value={draft.currency}
                    onChange={(e) => setDraft({ ...draft, currency: e.target.value })}
                    className="rounded border border-line bg-[#0e1219] px-1 py-1 text-[11px] text-slate-300"
                  >
                    {["USD", "EUR", "GBP", "JPY", "CNY"].map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="mb-1 space-y-1">
                  {draft.items.map((it, i) => (
                    <div key={i} className="flex gap-1">
                      <input
                        data-testid={`item-desc-${i}`}
                        value={it.description}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            items: draft.items.map((x, j) =>
                              j === i ? { ...x, description: e.target.value } : x
                            ),
                          })
                        }
                        placeholder="Description"
                        className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                      />
                      <input
                        data-testid={`item-qty-${i}`}
                        value={it.quantity}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            items: draft.items.map((x, j) =>
                              j === i ? { ...x, quantity: e.target.value } : x
                            ),
                          })
                        }
                        placeholder="1"
                        className="w-12 rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200"
                      />
                      <input
                        data-testid={`item-unit-${i}`}
                        value={it.unit}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            items: draft.items.map((x, j) =>
                              j === i ? { ...x, unit: e.target.value } : x
                            ),
                          })
                        }
                        placeholder="0.00"
                        className="w-20 rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                      />
                    </div>
                  ))}
                </div>

                <div className="mb-1 flex items-center gap-1">
                  <button
                    data-testid="add-line"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        items: [
                          ...draft.items,
                          { description: "", quantity: "1", unit: "" },
                        ],
                      })
                    }
                    className="rounded border border-line px-1.5 py-0.5 text-[10px] text-slate-500 hover:text-slate-300"
                  >
                    + line
                  </button>
                  <input
                    data-testid="invoice-discount"
                    value={draft.discount}
                    onChange={(e) => setDraft({ ...draft, discount: e.target.value })}
                    placeholder="discount"
                    className="w-20 rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[11px] text-slate-200 placeholder:text-slate-600"
                  />
                  <span className="ml-auto text-[10px] text-slate-500">
                    subtotal {money(draftPreview.subtotal, draft.currency)}
                    {draftPreview.rate > 0
                      ? ` · tax ${money(draftPreview.tax, draft.currency)}`
                      : ""}
                    {" · "}
                    <span data-testid="draft-total" className="text-slate-300">
                      {money(draftPreview.total, draft.currency)}
                    </span>
                  </span>
                </div>

                <button
                  data-testid="create-invoice"
                  onClick={createInvoice}
                  className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
                >
                  Create invoice
                </button>
              </div>
            ) : null}

            <ul data-testid="invoice-list" className="space-y-1">
              {invoices.map((inv) => (
                <li
                  key={inv.id}
                  data-testid={`invoice-${inv.id}`}
                  className="flex items-center gap-2 rounded border border-line bg-panel px-2 py-1.5"
                >
                  <button
                    data-testid={`open-invoice-${inv.id}`}
                    onClick={() => openInvoice(inv.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-slate-400">
                        {inv.number}
                      </span>
                      <span className="truncate text-sm text-slate-100">
                        {inv.client_name}
                      </span>
                      <span
                        className={`rounded px-1.5 text-[9px] ${STATUS_STYLE[inv.status]}`}
                      >
                        {inv.status}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-600">
                      issued {inv.issue_date} · due {inv.due_date}
                      {inv.paid_cents > 0
                        ? ` · paid ${money(inv.paid_cents, inv.currency)}`
                        : ""}
                    </div>
                  </button>
                  <span
                    data-testid={`invoice-total-${inv.id}`}
                    className="text-[11px] font-semibold tabular-nums text-slate-200"
                  >
                    {money(inv.total_cents, inv.currency)}
                  </span>
                </li>
              ))}
              {invoices.length === 0 ? (
                <li className="py-6 text-center text-[11px] text-slate-600">
                  No invoices yet.
                </li>
              ) : null}
            </ul>
          </div>
        )}
      </main>
    </div>
  );
}
