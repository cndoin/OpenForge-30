"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Lock,
  Unlock,
  Plus,
  Trash2,
  Copy,
  KeyRound,
  StickyNote,
  CreditCard,
  Search,
  AlertTriangle,
  Check,
  Eye,
  EyeOff,
} from "lucide-react";

interface VaultSummary {
  id: number;
  name: string;
  item_count: number;
}

interface Item {
  id: number;
  kind: string;
  name: string;
  username: string;
  password: string;
  url: string;
  notes: string;
}

const KIND_ICON: Record<string, React.ReactNode> = {
  login: <KeyRound size={12} />,
  note: <StickyNote size={12} />,
  card: <CreditCard size={12} />,
};

function strengthOf(pw: string): { score: number; label: string } {
  let score = 0;
  if (pw.length >= 12) score++;
  if (pw.length >= 16) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  const label = ["empty", "weak", "fair", "good", "strong", "excellent"][
    pw.length === 0 ? 0 : score
  ];
  return { score: pw.length === 0 ? 0 : score, label };
}

export default function Client() {
  const [vaults, setVaults] = useState<VaultSummary[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [master, setMaster] = useState("");
  const [unlocked, setUnlocked] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [failed, setFailed] = useState<number[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reveal, setReveal] = useState<Record<number, boolean>>({});
  const [copied, setCopied] = useState<number | null>(null);

  const [newVault, setNewVault] = useState({ name: "", master: "" });
  const [creating, setCreating] = useState(false);

  const [draft, setDraft] = useState({
    kind: "login",
    name: "",
    username: "",
    password: "",
    url: "",
    notes: "",
  });
  const [showDraft, setShowDraft] = useState(false);

  const loadVaults = useCallback(async () => {
    const r = await fetch("/api/vaults", { cache: "no-store" });
    if (!r.ok) return [];
    const data = await r.json();
    setVaults(data.vaults ?? []);
    return data.vaults as VaultSummary[];
  }, []);

  useEffect(() => {
    loadVaults().then((list) => {
      if (list.length && activeId === null) setActiveId(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadVaults]);

  const loadItems = useCallback(
    async (vaultId: number, pw: string) => {
      const r = await fetch(`/api/vaults/${vaultId}/items`, {
        cache: "no-store",
        headers: { "x-vault-master": pw },
      });
      if (r.status === 401) {
        setError("wrong master password");
        setUnlocked(false);
        return;
      }
      if (!r.ok) {
        setError((await r.json()).error ?? "could not open the vault");
        return;
      }
      const data = await r.json();
      setItems(data.items ?? []);
      setFailed(data.failed ?? []);
      setUnlocked(true);
      setError(null);
    },
    []
  );

  async function unlock() {
    if (activeId === null) return;
    await loadItems(activeId, master);
  }

  async function createVault() {
    setError(null);
    const r = await fetch("/api/vaults", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(newVault),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create vault");
      return;
    }
    setCreating(false);
    setNewVault({ name: "", master: "" });
    await loadVaults();
    setActiveId(data.vault.id);
    setMaster("");
    setUnlocked(false);
    setItems([]);
  }

  async function addItem() {
    if (activeId === null) return;
    setError(null);
    const r = await fetch(`/api/vaults/${activeId}/items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-vault-master": master,
      },
      body: JSON.stringify(draft),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not save item");
      return;
    }
    setDraft({
      kind: "login",
      name: "",
      username: "",
      password: "",
      url: "",
      notes: "",
    });
    setShowDraft(false);
    await loadItems(activeId, master);
    await loadVaults();
  }

  async function deleteItem(id: number) {
    if (activeId === null) return;
    if (!confirm("Delete this item?")) return;
    const r = await fetch(`/api/items/${id}`, {
      method: "DELETE",
      headers: { "x-vault-master": master },
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not delete");
      return;
    }
    await loadItems(activeId, master);
    await loadVaults();
  }

  async function copyPassword(item: Item) {
    try {
      await navigator.clipboard.writeText(item.password);
      setCopied(item.id);
      setTimeout(() => setCopied(null), 1200);
    } catch {
      setError("clipboard is not available in this context");
    }
  }

  function lock() {
    setUnlocked(false);
    setMaster("");
    setItems([]);
    setFailed([]);
    setReveal({});
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        i.username.toLowerCase().includes(q) ||
        i.url.toLowerCase().includes(q)
    );
  }, [items, query]);

  const weak = useMemo(
    () => items.filter((i) => i.password.length > 0 && i.password.length < 12).length,
    [items]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Bitwarden Lite
        </span>

        {unlocked ? (
          <>
            <div className="relative ml-2">
              <Search
                size={11}
                className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500"
              />
              <input
                data-testid="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search vault..."
                className="w-48 rounded border border-line bg-[#0e1219] py-1 pl-6 pr-2 text-xs text-slate-200 placeholder:text-slate-600"
              />
            </div>
            <span data-testid="item-count" className="text-[10px] text-slate-500">
              {filtered.length} item{filtered.length === 1 ? "" : "s"}
            </span>
            {weak > 0 ? (
              <span
                data-testid="weak-warning"
                className="rounded bg-amber-950/50 px-1.5 py-0.5 text-[10px] text-amber-300"
              >
                {weak} short password{weak === 1 ? "" : "s"}
              </span>
            ) : null}
            <button
              data-testid="lock"
              onClick={lock}
              className="ml-auto flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-xs text-slate-300 hover:bg-[#27334a]"
            >
              <Lock size={11} /> Lock
            </button>
          </>
        ) : (
          <span className="ml-auto text-[10px] text-slate-600">
            locked · master password required
          </span>
        )}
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
        <aside className="w-48 shrink-0 border-r border-line bg-panel p-2">
          <ul className="space-y-0.5">
            {vaults.map((v) => (
              <li key={v.id}>
                <button
                  data-testid={`vault-${v.id}`}
                  onClick={() => {
                    setActiveId(v.id);
                    setUnlocked(false);
                    setItems([]);
                    setMaster("");
                  }}
                  className={`w-full rounded px-1.5 py-1 text-left text-[11px] ${
                    activeId === v.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  {v.name}
                  <span className="ml-1 text-[9px] text-slate-600">
                    {v.item_count}
                  </span>
                </button>
              </li>
            ))}
          </ul>

          {creating ? (
            <div className="mt-2 space-y-1 border-t border-line pt-2">
              <input
                data-testid="new-vault-name"
                value={newVault.name}
                onChange={(e) => setNewVault({ ...newVault, name: e.target.value })}
                placeholder="Vault name"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
              />
              <input
                data-testid="new-vault-master"
                type="password"
                value={newVault.master}
                onChange={(e) =>
                  setNewVault({ ...newVault, master: e.target.value })
                }
                placeholder="Master password"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
              />
              <button
                data-testid="create-vault"
                onClick={createVault}
                className="w-full rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
              >
                Create vault
              </button>
            </div>
          ) : (
            <button
              data-testid="new-vault"
              onClick={() => setCreating(true)}
              className="mt-2 flex w-full items-center justify-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[11px] text-slate-300 hover:bg-[#27334a]"
            >
              <Plus size={10} /> New vault
            </button>
          )}
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          {activeId === null ? (
            <p className="text-sm text-slate-500">Create a vault to get started.</p>
          ) : !unlocked ? (
            <div className="mx-auto mt-16 max-w-xs text-center">
              <Lock size={28} className="mx-auto mb-3 opacity-40" />
              <p className="mb-2 text-sm text-slate-400">
                Enter the master password to unlock.
              </p>
              <input
                data-testid="master-input"
                type="password"
                value={master}
                onChange={(e) => setMaster(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") unlock();
                }}
                className="mb-2 w-full rounded border border-line bg-[#0e1219] px-2 py-1.5 text-center text-sm text-slate-200"
                placeholder="master password"
              />
              <button
                data-testid="unlock"
                onClick={unlock}
                className="flex w-full items-center justify-center gap-1 rounded bg-[#2563eb] px-3 py-1.5 text-xs text-white hover:bg-[#1d4ed8]"
              >
                <Unlock size={11} /> Unlock
              </button>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl">
              {failed.length > 0 ? (
                <div
                  data-testid="failed-banner"
                  className="mb-2 rounded border border-amber-900 bg-amber-950/30 px-2 py-1 text-[11px] text-amber-300"
                >
                  {failed.length} item{failed.length === 1 ? "" : "s"} could not be
                  decrypted: {failed.join(", ")}
                </div>
              ) : null}

              <ul data-testid="item-list" className="space-y-1">
                {filtered.map((item) => (
                  <li
                    key={item.id}
                    data-testid={`item-${item.id}`}
                    className="rounded border border-line bg-panel px-2 py-1.5"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-slate-500">
                        {KIND_ICON[item.kind] ?? <KeyRound size={12} />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm text-slate-100">
                          {item.name}
                        </div>
                        {item.username ? (
                          <div className="truncate font-mono text-[10px] text-slate-500">
                            {item.username}
                            {item.url ? ` · ${item.url}` : ""}
                          </div>
                        ) : null}
                      </div>

                      <code className="font-mono text-[11px] text-slate-400">
                        {reveal[item.id]
                          ? item.password || "—"
                          : item.password
                            ? "•".repeat(Math.min(item.password.length, 20))
                            : "—"}
                      </code>

                      <button
                        aria-label="Reveal"
                        data-testid={`reveal-${item.id}`}
                        onClick={() =>
                          setReveal((r) => ({ ...r, [item.id]: !r[item.id] }))
                        }
                        className="text-slate-600 hover:text-slate-300"
                      >
                        {reveal[item.id] ? <EyeOff size={12} /> : <Eye size={12} />}
                      </button>

                      <button
                        aria-label="Copy password"
                        data-testid={`copy-${item.id}`}
                        onClick={() => copyPassword(item)}
                        className="text-slate-600 hover:text-slate-300"
                      >
                        {copied === item.id ? (
                          <Check size={12} className="text-emerald-400" />
                        ) : (
                          <Copy size={12} />
                        )}
                      </button>

                      <button
                        aria-label="Delete item"
                        data-testid={`delete-item-${item.id}`}
                        onClick={() => deleteItem(item.id)}
                        className="text-slate-600 hover:text-red-400"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>

                    {item.notes ? (
                      <div className="mt-0.5 text-[10px] text-slate-500">
                        {item.notes}
                      </div>
                    ) : null}
                  </li>
                ))}
                {filtered.length === 0 ? (
                  <li className="py-6 text-center text-xs text-slate-600">
                    {query ? "Nothing matches that search." : "This vault is empty."}
                  </li>
                ) : null}
              </ul>

              {showDraft ? (
                <div className="mt-2 rounded border border-line bg-panel p-2">
                  <div className="mb-1 flex gap-1">
                    {["login", "note", "card"].map((k) => (
                      <button
                        key={k}
                        data-testid={`kind-${k}`}
                        onClick={() => setDraft({ ...draft, kind: k })}
                        className={`rounded px-2 py-0.5 text-[10px] capitalize ${
                          draft.kind === k
                            ? "bg-[#2563eb] text-white"
                            : "text-slate-500"
                        }`}
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <input
                      data-testid="draft-name"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      placeholder="Name"
                      className="rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                    />
                    <input
                      data-testid="draft-username"
                      value={draft.username}
                      onChange={(e) =>
                        setDraft({ ...draft, username: e.target.value })
                      }
                      placeholder="Username"
                      className="rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                    />
                    <input
                      data-testid="draft-password"
                      value={draft.password}
                      onChange={(e) =>
                        setDraft({ ...draft, password: e.target.value })
                      }
                      placeholder="Password"
                      className="rounded border border-line bg-[#0e1219] px-2 py-1 font-mono text-xs text-slate-200 placeholder:text-slate-600"
                    />
                    <input
                      data-testid="draft-url"
                      value={draft.url}
                      onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                      placeholder="URL"
                      className="rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                    />
                  </div>
                  <textarea
                    data-testid="draft-notes"
                    value={draft.notes}
                    onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                    placeholder="Notes"
                    rows={2}
                    className="mt-1 w-full resize-none rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                  />

                  {draft.password ? (
                    <div className="mt-1 flex items-center gap-2">
                      <span className="text-[10px] text-slate-600">strength</span>
                      <div className="h-1 flex-1 rounded bg-[#1e2635]">
                        <div
                          data-testid="strength-bar"
                          className={`h-1 rounded ${
                            strengthOf(draft.password).score >= 4
                              ? "bg-emerald-500"
                              : strengthOf(draft.password).score >= 3
                                ? "bg-amber-500"
                                : "bg-red-500"
                          }`}
                          style={{
                            width: `${(strengthOf(draft.password).score / 5) * 100}%`,
                          }}
                        />
                      </div>
                      <span className="text-[10px] text-slate-500">
                        {strengthOf(draft.password).label}
                      </span>
                    </div>
                  ) : null}

                  <div className="mt-1 flex gap-1">
                    <button
                      data-testid="save-item"
                      onClick={addItem}
                      className="rounded bg-[#2563eb] px-3 py-1 text-xs text-white hover:bg-[#1d4ed8]"
                    >
                      Save item
                    </button>
                    <button
                      onClick={() => setShowDraft(false)}
                      className="rounded px-2 py-1 text-xs text-slate-500 hover:text-slate-300"
                    >
                      cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  data-testid="new-item"
                  onClick={() => setShowDraft(true)}
                  className="mt-2 flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-xs text-slate-300 hover:bg-[#27334a]"
                >
                  <Plus size={11} /> Add item
                </button>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
