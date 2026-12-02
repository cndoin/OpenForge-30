"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Users,
  Plus,
  Trash2,
  AlertTriangle,
  Receipt,
  ArrowRight,
  Wallet,
  Check,
  Scale,
} from "lucide-react";

interface Member {
  id: number;
  name: string;
}

interface Share {
  member_id: number;
  amount_cents: number;
}

interface Expense {
  id: number;
  description: string;
  amount_cents: number;
  paid_by: number;
  paid_by_name: string;
  split_mode: string;
  created_at: string;
  shares: Share[];
}

interface Balance {
  member_id: number;
  name: string;
  paid_cents: number;
  owed_cents: number;
  balance_cents: number;
}

interface Transfer {
  from_member: number;
  from_name: string;
  to_member: number;
  to_name: string;
  amount_cents: number;
}

interface GroupPayload {
  group: { id: number; name: string };
  members: Member[];
  expenses: Expense[];
  balances: Balance[];
  settlements: {
    id: number;
    from_name: string;
    to_name: string;
    amount_cents: number;
  }[];
  transfers: Transfer[];
  consistent: boolean;
}

interface GroupSummary {
  id: number;
  name: string;
  member_count: number;
  expense_count: number;
  total_cents: number;
}

function money(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(cents));
  return `${sign}$${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export default function Client() {
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [data, setData] = useState<GroupPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showNewGroup, setShowNewGroup] = useState(false);
  const [newGroup, setNewGroup] = useState({ name: "", members: "" });

  const [draft, setDraft] = useState({
    description: "",
    amount: "",
    paid_by: "",
    splitWith: [] as number[],
    mode: "equal" as "equal" | "exact",
    exact: {} as Record<number, string>,
  });
  const [showExpense, setShowExpense] = useState(false);

  const [settleAmount, setSettleAmount] = useState("");
  const [settleTo, setSettleTo] = useState("");

  const loadGroups = useCallback(async () => {
    const r = await fetch("/api/groups", { cache: "no-store" });
    if (!r.ok) return [];
    const d = await r.json();
    setGroups(d.groups ?? []);
    return d.groups as GroupSummary[];
  }, []);

  const loadGroup = useCallback(async (id: number) => {
    const r = await fetch(`/api/groups?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const d: GroupPayload = await r.json();
    setData(d);
    // default the payer to the first member and select everyone for the split
    setDraft((prev) => ({
      ...prev,
      paid_by: prev.paid_by || String(d.members[0]?.id ?? ""),
      splitWith: d.members.map((m) => m.id),
    }));
  }, []);

  useEffect(() => {
    loadGroups().then((list) => {
      if (!list.length) return;
      const fromUrl = new URL(window.location.href).searchParams.get("group");
      const parsed = fromUrl === null ? NaN : Number(fromUrl);
      const match = list.find((g) => g.id === parsed);
      setActiveId(match ? match.id : list[0].id);
    });
  }, [loadGroups]);

  useEffect(() => {
    if (activeId === null) return;
    loadGroup(activeId);
    const url = new URL(window.location.href);
    url.searchParams.set("group", String(activeId));
    window.history.replaceState(null, "", url.toString());
  }, [activeId, loadGroup]);

  async function createGroup() {
    setError(null);
    const r = await fetch("/api/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newGroup.name,
        members: newGroup.members.split(",").map((m) => m.trim()).filter(Boolean),
      }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not create the group");
      return;
    }
    setNewGroup({ name: "", members: "" });
    setShowNewGroup(false);
    await loadGroups();
    setActiveId(d.group.id);
  }

  async function addExpense() {
    if (activeId === null) return;
    setError(null);

    const payload: Record<string, unknown> = {
      group_id: activeId,
      description: draft.description,
      amount: draft.amount,
      paid_by: Number(draft.paid_by),
      split_mode: draft.mode,
    };

    if (draft.mode === "exact") {
      payload.exact = Object.entries(draft.exact)
        .filter(([, value]) => value.trim() !== "")
        .map(([memberId, value]) => {
          const [whole, fraction = ""] = String(value).replace(/[$,\s]/g, "").split(".");
          return {
            member_id: Number(memberId),
            amount_cents: Number(whole || 0) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2) || 0),
          };
        });
    } else {
      payload.member_ids = draft.splitWith;
    }

    const r = await fetch("/api/expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not record the expense");
      return;
    }

    setData(d);
    setDraft({
      description: "",
      amount: "",
      paid_by: String(data?.members[0]?.id ?? ""),
      splitWith: data?.members.map((m) => m.id) ?? [],
      mode: "equal",
      exact: {},
    });
    setShowExpense(false);
    await loadGroups();
  }

  async function deleteExpense(id: number) {
    if (!confirm("Delete this expense?")) return;
    const r = await fetch(`/api/expenses?id=${id}`, { method: "DELETE" });
    if (r.ok) setData(await r.json());
    await loadGroups();
  }

  async function recordSettlement() {
    if (activeId === null) return;
    setError(null);

    const from = data?.balances.find((b) => b.balance_cents < 0);
    if (!from) {
      setError("nobody owes anything, so there is nothing to settle");
      return;
    }

    const r = await fetch("/api/settlements", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        group_id: activeId,
        from_member: from.member_id,
        to_member: Number(settleTo),
        amount: settleAmount,
      }),
    });

    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not record the settlement");
      return;
    }
    setData(d);
    setSettleAmount("");
    await loadGroups();
  }

  async function removeGroup(id: number) {
    if (!confirm("Delete this group and everything in it?")) return;
    await fetch(`/api/groups?id=${id}`, { method: "DELETE" });
    const list = await loadGroups();
    setActiveId(list.length ? list[0].id : null);
    if (!list.length) setData(null);
  }

  const totalCents = useMemo(
    () => data?.expenses.reduce((n, e) => n + e.amount_cents, 0) ?? 0,
    [data]
  );

  const creditors = useMemo(
    () => (data?.balances ?? []).filter((b) => b.balance_cents > 0),
    [data]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Wallet size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Splitwise Lite
        </span>

        {data ? (
          <span className="ml-2 text-[11px] text-slate-400">{data.group.name}</span>
        ) : null}

        <span data-testid="total" className="ml-auto text-[10px] text-slate-500">
          {money(totalCents)} total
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

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-48 shrink-0 flex-col border-r border-line bg-panel p-2">
          <h3 className="mb-1 shrink-0 text-[10px] uppercase tracking-wider text-slate-500">
            Groups
          </h3>
          <ul
            data-testid="group-list"
            className="min-h-0 flex-1 space-y-0.5 overflow-y-auto"
          >
            {groups.map((g) => (
              <li key={g.id} className="group flex items-center gap-0.5">
                <button
                  data-testid={`group-${g.id}`}
                  onClick={() => setActiveId(g.id)}
                  className={`min-w-0 flex-1 rounded px-1.5 py-1 text-left text-[11px] ${
                    activeId === g.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <span className="block truncate">{g.name}</span>
                  <span className="text-[9px] text-slate-600">
                    {money(g.total_cents)}
                  </span>
                </button>
                <button
                  aria-label="Delete group"
                  data-testid={`delete-group-${g.id}`}
                  onClick={() => removeGroup(g.id)}
                  className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                >
                  <Trash2 size={8} />
                </button>
              </li>
            ))}
            {groups.length === 0 ? (
              <li className="py-4 text-center text-[10px] text-slate-600">
                No groups yet.
              </li>
            ) : null}
          </ul>

          {showNewGroup ? (
            <div className="mt-2 shrink-0 space-y-1">
              <input
                data-testid="new-group-name"
                value={newGroup.name}
                onChange={(e) => setNewGroup({ ...newGroup, name: e.target.value })}
                placeholder="Trip to Lisbon"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
              />
              <input
                data-testid="new-group-members"
                value={newGroup.members}
                onChange={(e) => setNewGroup({ ...newGroup, members: e.target.value })}
                placeholder="Ada, Grace, Alan"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
              />
              <button
                data-testid="create-group"
                onClick={createGroup}
                className="w-full rounded bg-[#2563eb] px-2 py-1 text-[10px] text-white"
              >
                Create
              </button>
            </div>
          ) : (
            <button
              data-testid="new-group-toggle"
              onClick={() => setShowNewGroup(true)}
              className="mt-2 flex shrink-0 items-center justify-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
            >
              <Plus size={9} /> New group
            </button>
          )}
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          {!data ? (
            <div className="mt-16 text-center text-slate-600">
              <Users size={28} className="mx-auto mb-2 opacity-40" />
              <p className="text-xs">Create a group to start splitting.</p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl">
              {!data.consistent ? (
                <div
                  data-testid="inconsistent"
                  className="mb-3 rounded border border-red-900/50 bg-red-950/30 px-3 py-2 text-[11px] text-red-300"
                >
                  The ledger does not balance to zero, so no settle-up plan is shown.
                  One of the expenses is missing a share.
                </div>
              ) : null}

              <div className="mb-3 grid grid-cols-2 gap-3">
                <section className="rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                    <Scale size={8} /> Balances
                  </h3>
                  <ul data-testid="balances" className="space-y-0.5">
                    {data.balances.map((b) => (
                      <li
                        key={b.member_id}
                        data-testid={`balance-${b.member_id}`}
                        className="flex items-center gap-2 text-[11px]"
                      >
                        <span className="min-w-0 flex-1 truncate text-slate-300">
                          {b.name}
                        </span>
                        <span
                          className={`tabular-nums ${
                            b.balance_cents > 0
                              ? "text-emerald-400"
                              : b.balance_cents < 0
                                ? "text-red-400"
                                : "text-slate-600"
                          }`}
                        >
                          {b.balance_cents === 0
                            ? "settled"
                            : money(b.balance_cents)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>

                <section className="rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
                    <ArrowRight size={8} /> Settle up
                  </h3>
                  {data.transfers.length === 0 ? (
                    <p
                      data-testid="all-settled"
                      className="text-[10px] text-emerald-500"
                    >
                      {data.consistent ? "Everyone is settled." : "Unavailable."}
                    </p>
                  ) : (
                    <ul data-testid="transfers" className="space-y-0.5">
                      {data.transfers.map((t, i) => (
                        <li
                          key={i}
                          className="flex items-center gap-1 text-[11px] text-slate-400"
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {t.from_name}
                          </span>
                          <ArrowRight size={8} className="shrink-0 text-slate-600" />
                          <span className="min-w-0 flex-1 truncate">
                            {t.to_name}
                          </span>
                          <span className="tabular-nums text-slate-200">
                            {money(t.amount_cents)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>

              <div className="mb-2 flex items-center gap-2">
                <h3 className="text-[10px] uppercase tracking-wider text-slate-500">
                  Expenses
                </h3>
                <button
                  data-testid="add-expense-toggle"
                  onClick={() => setShowExpense((v) => !v)}
                  className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
                >
                  <Plus size={10} /> Add expense
                </button>
              </div>

              {showExpense ? (
                <div className="mb-2 rounded border border-line bg-panel p-2">
                  <div className="mb-1 flex gap-1">
                    <input
                      data-testid="expense-description"
                      value={draft.description}
                      onChange={(e) =>
                        setDraft({ ...draft, description: e.target.value })
                      }
                      placeholder="Dinner"
                      className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                    />
                    <input
                      data-testid="expense-amount"
                      value={draft.amount}
                      onChange={(e) => setDraft({ ...draft, amount: e.target.value })}
                      placeholder="0.00"
                      className="w-20 rounded border border-line bg-[#0e1219] px-2 py-1 text-right text-[11px] tabular-nums text-slate-200 placeholder:text-slate-600"
                    />
                  </div>

                  <div className="mb-1 flex items-center gap-1">
                    <span className="text-[10px] text-slate-500">paid by</span>
                    <select
                      data-testid="expense-payer"
                      value={draft.paid_by}
                      onChange={(e) =>
                        setDraft({ ...draft, paid_by: e.target.value })
                      }
                      className="rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[10px] text-slate-300"
                    >
                      {data.members.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>

                    <span className="ml-2 text-[10px] text-slate-500">split</span>
                    <select
                      data-testid="expense-mode"
                      value={draft.mode}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          mode: e.target.value as "equal" | "exact",
                        })
                      }
                      className="rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[10px] text-slate-300"
                    >
                      <option value="equal">equally</option>
                      <option value="exact">exact amounts</option>
                    </select>
                  </div>

                  {draft.mode === "equal" ? (
                    <div className="mb-1 flex flex-wrap gap-1">
                      {data.members.map((m) => {
                        const on = draft.splitWith.includes(m.id);
                        return (
                          <button
                            key={m.id}
                            data-testid={`split-${m.id}`}
                            onClick={() =>
                              setDraft({
                                ...draft,
                                splitWith: on
                                  ? draft.splitWith.filter((x) => x !== m.id)
                                  : [...draft.splitWith, m.id],
                              })
                            }
                            className={`rounded px-1.5 py-0.5 text-[10px] ${
                              on
                                ? "bg-[#2563eb] text-white"
                                : "bg-[#1e2635] text-slate-400"
                            }`}
                          >
                            {m.name}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="mb-1 space-y-0.5">
                      {data.members.map((m) => (
                        <div key={m.id} className="flex items-center gap-1">
                          <span className="w-20 truncate text-[10px] text-slate-400">
                            {m.name}
                          </span>
                          <input
                            data-testid={`exact-${m.id}`}
                            value={draft.exact[m.id] ?? ""}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                exact: { ...draft.exact, [m.id]: e.target.value },
                              })
                            }
                            placeholder="0.00"
                            className="w-20 rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-right text-[10px] tabular-nums text-slate-200 placeholder:text-slate-600"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  <button
                    data-testid="save-expense"
                    onClick={addExpense}
                    className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
                  >
                    Save
                  </button>
                </div>
              ) : null}

              <ul data-testid="expenses" className="space-y-1">
                {data.expenses.map((e) => (
                  <li
                    key={e.id}
                    data-testid={`expense-${e.id}`}
                    className="group flex items-start gap-2 rounded border border-line bg-panel px-2 py-1.5"
                  >
                    <Receipt size={11} className="mt-0.5 shrink-0 text-slate-600" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate text-[12px] text-slate-100">
                          {e.description}
                        </span>
                        <span className="tabular-nums text-[12px] text-slate-200">
                          {money(e.amount_cents)}
                        </span>
                      </div>
                      <div className="text-[9px] text-slate-600">
                        {e.paid_by_name} paid · split{" "}
                        {e.split_mode === "exact" ? "by amount" : "equally"} ·{" "}
                        {e.shares
                          .map(
                            (s) =>
                              `${data.members.find((m) => m.id === s.member_id)?.name ?? "?"} ${money(s.amount_cents)}`
                          )
                          .join(", ")}
                      </div>
                    </div>
                    <button
                      aria-label="Delete expense"
                      data-testid={`delete-expense-${e.id}`}
                      onClick={() => deleteExpense(e.id)}
                      className="shrink-0 text-slate-600 opacity-0 group-hover:opacity-100 hover:text-red-400"
                    >
                      <Trash2 size={9} />
                    </button>
                  </li>
                ))}
                {data.expenses.length === 0 ? (
                  <li className="py-6 text-center text-[11px] text-slate-600">
                    No expenses yet.
                  </li>
                ) : null}
              </ul>

              {data.transfers.length > 0 && data.consistent ? (
                <section className="mt-3 rounded border border-line bg-panel p-2">
                  <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                    Record a payment
                  </h3>
                  <div className="flex items-center gap-1">
                    <select
                      data-testid="settle-to"
                      value={settleTo}
                      onChange={(e) => setSettleTo(e.target.value)}
                      className="rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[10px] text-slate-300"
                    >
                      <option value="">paid to...</option>
                      {creditors.map((c) => (
                        <option key={c.member_id} value={c.member_id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <input
                      data-testid="settle-amount"
                      value={settleAmount}
                      onChange={(e) => setSettleAmount(e.target.value)}
                      placeholder="0.00"
                      className="w-20 rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-right text-[10px] tabular-nums text-slate-200 placeholder:text-slate-600"
                    />
                    <button
                      data-testid="record-settlement"
                      onClick={recordSettlement}
                      className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-0.5 text-[10px] text-slate-300"
                    >
                      <Check size={9} /> record
                    </button>
                  </div>
                  {data.settlements.length > 0 ? (
                    <ul className="mt-1 space-y-0.5">
                      {data.settlements.map((s) => (
                        <li
                          key={s.id}
                          className="flex items-center gap-1 text-[10px] text-slate-600"
                        >
                          <Check size={8} className="text-emerald-600" />
                          {s.from_name} → {s.to_name}{" "}
                          <span className="tabular-nums">
                            {money(s.amount_cents)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              ) : null}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
